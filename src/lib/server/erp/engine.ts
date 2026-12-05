/**
 * The shared-database backend for `api.*` (decision D-1: business rules stay in TypeScript and run on the server).
 *
 * One request = one Postgres transaction, run as the `authenticated` role with the verified user's claims, so Row
 * Level Security applies to every statement (the server holds no privilege of its own — role erp_server, NOINHERIT):
 *   1. writes take one advisory lock (one business write at a time, as `tx()` in the browser) BEFORE loading, so every
 *      write validates against the latest committed data;
 *   2. the unchanged `api.<method>` runs on an in-memory copy (src/lib/request-scope.ts). Collections are loaded on
 *      demand: a read of one not loaded yet stops the method (NeedData), loads it, and runs the method again from the
 *      start — nothing touches the database until the method has finished, so a re-run is safe;
 *   3. the changes are written in foreign-key order (updates guarded by the version loaded), then the audit events;
 *   4. COMMIT — the deferred database checks (stock never below zero, audit presence, allocations, invoice lines) run
 *      here; any failure rolls back everything.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import { registerScopeGetter, NeedData, type RequestIdentity, type RequestScope } from "@/lib/request-scope"
import type { AuditEvent, AuditReview, CollectionKey, Settings } from "@/lib/types"
import { TARGETED_KEY } from "@/lib/storage/local-store"
import { applyDeletes, applyUpserts, insertEvents, insertReviews, loadAudit, loadSettings, SPECS, targetedRead, WRITE_ORDER, writeSettings, type LoadCtx, type Sql } from "./tables"

const als = new AsyncLocalStorage<RequestScope>()
registerScopeGetter(() => als.getStore())

/** Runs `fn` inside one database transaction (implemented by `postgres` in production and PGlite in the checks). */
export type Transact = <T>(fn: (sql: Sql) => Promise<T>) => Promise<T>

/** localStorage key of each collection (as src/lib/storage/local-store.ts names them). */
const KEY: Record<CollectionKey, string> = {
  customers: "vt:customers", vehicles: "vt:vehicles", drivers: "vt:drivers", trips: "vt:trips", diesel_entries: "vt:fuelEntries", adblue_entries: "vt:adBlueEntries",
  vehicle_assignments: "vt:vehicleAssignments", month_locks: "vt:monthLocks", fuel_stations: "vt:fuelStations", adblue_purchases: "vt:adBluePurchases", adblue_vendors: "vt:adBlueVendors", tanker_loads: "vt:tankerLoads",
  tanker_dispenses: "vt:tankerDispenses", tankers: "vt:tankers", tanker_transfers: "vt:tankerTransfers", tanker_adjustments: "vt:tankerAdjustments", industrial_supplies: "vt:industrialSupplies", tyre_masters: "vt:tyreMasters", tyre_invoices: "vt:tyreInvoices", tyre_payments: "vt:tyrePayments", expenses: "vt:expenses", brokers: "vt:brokers", expense_month_locks: "vt:expenseMonthLocks", expense_import_batches: "vt:expenseImportBatches", broker_allocations: "vt:brokerAllocations", adblue_payments: "vt:adBluePayments", invoices: "vt:invoices", payments: "vt:payments",
  maintenance_masters: "vt:maintenanceMasters", maintenance_invoices: "vt:maintenanceInvoices", mileage_alerts: "vt:mileageAlerts",
  // Finance → EMI (owner, 5 Dec 2026): browser data only for now — never read or written on the shared database.
  emi_loans: "vt:emiLoans", emi_deductions: "vt:emiDeductions", emi_adjustments: "vt:emiAdjustments", emi_notifications: "vt:emiNotifications",
}
const COLLECTION_OF = new Map(Object.entries(KEY).map(([k, v]) => [v, k as CollectionKey]))
const SETTINGS = "vt:settings"
const EVENTS = "vt:auditEvents"
const REVIEWS = "vt:auditReviews"

/** A read-only transaction as the verified user (role authenticated + claims, RLS on) — for the Dev backup route. */
export const beginAsUser = (sql: Sql, identity: RequestIdentity) => begin(sql, identity, false)

async function begin(sql: Sql, identity: RequestIdentity, write: boolean) {
  // One round trip: set_config('role', …, true) is SET LOCAL ROLE — RLS applies to everything after it.
  await sql(`select set_config('role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('timezone', 'UTC', true), set_config('statement_timeout', '20s', true)`, [
    identity.userId,
    JSON.stringify({ sub: identity.userId, role: "authenticated" }),
  ])
  // ponytail: one company-wide write lock (as the browser's tx queue); per-tanker / per-station locks if writes ever queue up.
  if (write) await sql(`select pg_advisory_xact_lock(hashtext('vishal-erp:write'))`)
}

async function load(sql: Sql, key: string, ctx: LoadCtx): Promise<unknown> {
  if (key.startsWith(TARGETED_KEY)) {
    const [name, params] = JSON.parse(key.slice(TARGETED_KEY.length)) as [string, unknown]
    return targetedRead(sql, name, params)
  }
  if (key === SETTINGS) return loadSettings(sql)
  if (key === EVENTS || key === REVIEWS) {
    const a = await loadAudit(sql)
    return key === EVENTS ? a.events : a.reviews
  }
  const c = COLLECTION_OF.get(key)
  if (!c) return [] // a key the API never stores in the database
  return SPECS[c].load(sql, ctx)
}

/**
 * Runs one API call for the verified account. `expected` = the record versions the user's screen showed
 * (optimistic concurrency). Throws the method's own error (validation, permission, conflict) or a database error.
 */
export async function runInDatabase<T>(transact: Transact, identity: RequestIdentity, write: boolean, expected: Record<string, string>, call: () => Promise<T>): Promise<T> {
  return transact(async (sql) => {
    await begin(sql, identity, write)
    // Tata Adblue: the customers Dev granted, read under RLS (own rows only). Every other role: no customer limit.
    const customerIds = identity.role === "TATA_ADBLUE" ? new Set((await sql<{ c: string }>(`select customer_id as c from core.profile_customer_access where profile_id = (select private.current_profile_id())`)).map((r) => r.c)) : undefined
    const ctx: LoadCtx = { extras: new Map() }
    const loaded = new Map<string, unknown>()
    for (let attempt = 0; ; attempt++) {
      // Writes: a fresh in-memory copy for every run (a re-run never sees the previous run's half-done changes).
      // Reads change nothing, so every run shares what was loaded — as the browser backend shares its parsed cache.
      const cache = new Map<string, unknown>(write ? [...loaded].map(([k, v]) => [k, structuredClone(v)]) : loaded)
      // The versions too: a run that advanced them (advanceVersion) and then needed data must not leak into the re-run.
      const scope: RequestScope = { identity, cache, written: new Set(), expected: { ...expected }, newEvents: [], newReviews: [], customerIds }
      try {
        const result = await als.run(scope, call)
        if (write) await persist(sql, scope, loaded, ctx)
        return result
      } catch (e) {
        if (!(e instanceof NeedData) || attempt > 40) throw e
        const value = await load(sql, e.key, ctx)
        // Development and the checks: a read that changed loaded data in place would fail here instead of leaking
        // into its own re-run. (Production skips the walk; the checks run every read path through it.)
        loaded.set(e.key, !write && process.env.NODE_ENV !== "production" ? deepFreeze(value) : value)
      }
    }
  })
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v)
    for (const x of Object.values(v)) deepFreeze(x)
  }
  return v
}

async function persist(sql: Sql, scope: RequestScope, loaded: Map<string, unknown>, ctx: LoadCtx) {
  const wctx = { ...ctx, identity: scope.identity, audited: new Set((scope.newEvents as AuditEvent[]).map((e) => e.recordId)) }
  const keys = [...scope.written]
  if (keys.includes(SETTINGS)) await writeSettings(sql, loaded.get(SETTINGS) as Settings, scope.cache.get(SETTINGS) as Settings)
  const changed = WRITE_ORDER.filter((c) => keys.includes(KEY[c]))
  const before = (c: CollectionKey) => (loaded.get(KEY[c]) ?? []) as { id: string; updatedAt: string }[]
  const after = (c: CollectionKey) => (scope.cache.get(KEY[c]) ?? []) as { id: string; updatedAt: string }[]
  for (const c of [...changed].reverse()) await applyDeletes(sql, c, before(c), after(c))
  for (const c of changed) await applyUpserts(sql, c, before(c), after(c), wctx)
  await insertEvents(sql, scope.newEvents as AuditEvent[], scope.identity)
  await insertReviews(sql, scope.newReviews as AuditReview[], scope.identity)
}

/**
 * Modules changed since `since` (20-second polling, OD-5): the audit trail records every write, so its newest events
 * say what to refresh. `private.changed_modules` returns module names only — never events — for the modules the role
 * may view (the AdBlue profiles can't read the audit trail itself). The 2-minute overlap covers transactions that
 * committed out of `at` order; refreshing twice is harmless.
 */
export async function changesSince(transact: Transact, identity: RequestIdentity, since: string | null) {
  return transact(async (sql) => {
    await begin(sql, identity, false)
    const [now] = await sql<{ now: string }>(`select to_jsonb(clock_timestamp()) #>> '{}' as now`)
    if (!since) return { cursor: now.now, modules: [] as string[] }
    const rows = await sql<{ module: string }>(`select private.changed_modules($1::timestamptz) as module`, [since])
    return { cursor: now.now, modules: rows.map((r) => r.module) }
  })
}
