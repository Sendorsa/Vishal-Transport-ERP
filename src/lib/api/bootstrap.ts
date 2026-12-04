import { buildEvent } from "@/domain/audit"
import {
  appendAuditEvent,
  COLLECTION_KEYS,
  SCHEMA_VERSION,
  clearAll,
  isBrowser,
  migrateStorage,
  readAuditEvents,
  readCollection,
  readMeta,
  readSettings,
  writeCollection,
  writeMeta,
  writeSettings,
} from "@/lib/storage/local-store"
import type { CollectionKey, CollectionMap, Settings } from "@/lib/types"
import { requestScope } from "@/lib/request-scope"
import { defaultRepairTypes } from "@/domain/tyre"
import { DEFAULT_SETTINGS, cleanWorkspace, generateSeedData } from "@/lib/storage/seed"
import { EXPENSE_RESTORE_COLLECTIONS, expenseFigures, expenseLinkProblems, type ExpenseExport, type ExpenseFigures, type ExpenseRestoreCollection } from "@/domain/expense-export"
import { EXPENSE_SECTIONS, BROKER_ENTRY_LABEL } from "@/domain/expenses"

/** Seeds demo data on first use (or after a schema change). Idempotent and synchronous. */
/**
 * First use, and app-loaded demo data nobody has touched, become the clean go-live workspace (owner, 1 Nov 2026):
 * demo data is never loaded automatically any more — only by Settings → Reset to demo data. Real data is never
 * replaced: restored / imported data, a workspace someone has typed into (including typed-into demo data) and data
 * of unknown origin are kept and only migrated (migrateStorage) when the data format changes.
 */
export function ensureSeeded() {
  // The shared database is never seeded or migrated by app code (schema: supabase/migrations; data: the users).
  if (!isBrowser() || requestScope()) return
  migrateStorage()
  const meta = readMeta()
  if (meta && meta.version === SCHEMA_VERSION && meta.source !== "DEMO") return // the common case, without reading the audit log
  if (meta && meta.source !== "DEMO") return writeMeta({ ...meta, version: SCHEMA_VERSION })
  const events = readAuditEvents()
  const lastReset = events.findLastIndex((e) => e.action === "DATA_RESET")
  const userWrote = events.slice(lastReset + 1).some((e) => e.actor.kind !== "SYSTEM")
  // Demo data the app loaded by itself (first use, before 1 Nov 2026) vs. demo data someone chose (Settings → Reset).
  const autoLoaded = lastReset < 0 || events[lastReset].actor.kind === "SYSTEM"
  if (meta && meta.version === SCHEMA_VERSION && !(autoLoaded && !userWrote)) return // chosen demo data, or typed into: kept
  // Typed-into demo data after a format change, or data whose meta key was lost: real — kept, "unknown origin" from now on.
  if (meta ? userWrote : COLLECTION_KEYS.some((k) => readCollection(k).length > 0))
    return writeMeta({ version: SCHEMA_VERSION, seededAt: meta?.seededAt ?? new Date().toISOString() })
  loadEmptyWorkspace()
  // Done by the app, not a user: recorded as a SYSTEM event (and the boundary for "Edited" badges).
  appendAuditEvent(
    buildEvent(
      { action: "DATA_RESET", module: "System", recordType: "Data", recordId: "workspace", label: !meta ? "Clean workspace created on first use" : autoLoaded && !userWrote ? "Automatically loaded demo data replaced by the clean go-live workspace" : "Demo data replaced by the clean workspace after an app data-format change" },
      { kind: "SYSTEM", userId: null, name: null, role: null },
      `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      new Date().toISOString()
    )
  )
}

/**
 * Expense collections are never replaced by Load demo data, Clear all data or Restore from file in a browser (Phase 2B,
 * C-7, owner 27 Nov 2026): a whole-workspace operation keeps this browser's Expense data exactly as it is.
 */
export const EXPENSE_COLLECTIONS: CollectionKey[] = ["expenses", "brokers", "expense_month_locks", "expense_import_batches", "broker_allocations"]
const resettable = COLLECTION_KEYS.filter((k) => !EXPENSE_COLLECTIONS.includes(k))

export function loadDemoData() {
  clearAll()
  const data = generateSeedData(new Date())
  writeSettings(data.settings)
  for (const key of resettable) writeCollection(key, data[key] as never)
  writeMeta({ version: SCHEMA_VERSION, seededAt: new Date().toISOString(), source: "DEMO" })
}

/** Empty workspace: default master data, no transactions. */
/**
 * The clean go-live workspace (cleanWorkspace in seed.ts): company configuration, the internal tanker source and the
 * three tankers with their vehicles; nothing else, zero stock. Used on first use and by Settings → Clear all data.
 */
export function loadEmptyWorkspace(opts: { expenses?: boolean } = {}) {
  clearAll(opts)
  writeSettings(structuredClone(DEFAULT_SETTINGS))
  for (const key of resettable) writeCollection(key, [])
  const clean = cleanWorkspace(new Date())
  writeCollection("fuel_stations", clean.fuel_stations)
  writeCollection("vehicles", clean.vehicles)
  writeCollection("tankers", clean.tankers)
  writeCollection("tyre_masters", defaultRepairTypes(new Date().toISOString())) // Tyre Data's starting repair types
  writeMeta({ version: SCHEMA_VERSION, seededAt: new Date().toISOString(), source: "EMPTY" })
}

/* ------------------------------------------------------------------ Backup files */

/** A full data backup (Settings → Export) — also the format of prepared imports. The audit log is not part of it. */
export interface BackupFile {
  format: "vishal-erp-backup"
  version: number
  exportedAt: string
  /** What the file holds, e.g. "Fuel import FY 2026-27 from New data". */
  label?: string
  settings: Settings
  collections: Partial<{ [K in CollectionKey]: CollectionMap[K][] }>
}

export function exportBackup(label?: string): BackupFile {
  ensureSeeded()
  return {
    format: "vishal-erp-backup",
    version: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    label,
    settings: readSettings()!,
    collections: Object.fromEntries(COLLECTION_KEYS.map((k) => [k, readCollection(k)])),
  }
}

/**
 * Checks a backup before anything is replaced: shape, unique ids, and that every fill, load and payment
 * points at a record in the file. Also accepts the older flat export ({ settings, customers, … }).
 */
export function parseBackup(raw: unknown): BackupFile {
  const o = (raw ?? {}) as Record<string, unknown>
  const file: BackupFile =
    o.format === "vishal-erp-backup"
      ? (o as unknown as BackupFile)
      : { format: "vishal-erp-backup", version: 0, exportedAt: String(o.exportedAt ?? ""), settings: o.settings as Settings, collections: Object.fromEntries(COLLECTION_KEYS.filter((k) => k in o).map((k) => [k, o[k]])) }
  const errors: string[] = []
  if (!file.settings || !Array.isArray(file.settings.companies)) errors.push("settings are missing")
  if (file.version > SCHEMA_VERSION) errors.push(`the file is from a newer app version (${file.version})`)
  const ids = {} as Record<CollectionKey, Set<string>>
  for (const k of COLLECTION_KEYS) {
    const list = file.collections[k] ?? []
    if (!Array.isArray(list)) {
      errors.push(`${k} is not a list`)
      continue
    }
    ids[k] = new Set()
    for (const r of list as { id?: unknown }[]) {
      if (typeof r?.id !== "string" || !r.id) errors.push(`${k}: a record has no id`)
      else if (ids[k].has(r.id)) errors.push(`${k}: duplicate id ${r.id}`)
      else ids[k].add(r.id)
    }
  }
  const c = file.collections
  const missing = (what: string, set: Set<string> | undefined, id: string | null | undefined) => {
    if (id && !set?.has(id)) errors.push(`${what} points to a missing record ${id}`)
  }
  for (const d of c.diesel_entries ?? []) {
    missing(`diesel entry ${d.id}`, ids.vehicles, d.vehicleId)
    missing(`diesel entry ${d.id}`, ids.fuel_stations, d.vendorId)
    missing(`diesel entry ${d.id}`, ids.customers, d.customerId)
  }
  for (const l of c.tanker_loads ?? []) if (!l.opening) missing(`tanker load ${l.id}`, ids.fuel_stations, l.stationId)
  for (const p of c.payments ?? []) missing(`payment ${p.id}`, ids.fuel_stations, p.direction === "OUT" ? p.vendorId : null)
  for (const x of [...(c.tanker_loads ?? []), ...(c.tanker_dispenses ?? []), ...(c.diesel_entries ?? []).filter((d) => d.tankerId)]) missing(`tanker record ${x.id}`, ids.tankers, x.tankerId)
  for (const t of c.tanker_transfers ?? []) {
    missing(`tanker transfer ${t.id}`, ids.tankers, t.fromTankerId)
    missing(`tanker transfer ${t.id}`, ids.tankers, t.toTankerId)
  }
  for (const a of c.tanker_adjustments ?? []) missing(`tanker adjustment ${a.id}`, ids.tankers, a.tankerId)
  for (const x of c.industrial_supplies ?? []) {
    missing(`industrial supply ${x.id}`, ids.customers, x.customerId)
    for (const a of x.allocations ?? []) missing(`industrial supply ${x.id}`, ids.tankers, a.tankerId)
  }
  for (const x of [...(c.adblue_purchases ?? []), ...(c.adblue_entries ?? [])]) missing(`AdBlue record ${x.id}`, ids.adblue_vendors, x.adblueVendorId)
  for (const x of c.tyre_invoices ?? []) {
    missing(`tyre invoice ${x.id}`, ids.vehicles, x.vehicleId)
    missing(`tyre invoice ${x.id}`, ids.customers, x.customerId)
    for (const m of [x.supplierId, ...(x.items ?? []).flatMap((i) => [i.repairTypeId, i.brandId, i.sizeId])]) missing(`tyre invoice ${x.id}`, ids.tyre_masters, m)
  }
  for (const p of c.tyre_payments ?? []) {
    missing(`tyre payment ${p.id}`, ids.tyre_masters, p.supplierId)
    for (const a of p.allocations ?? []) missing(`tyre payment ${p.id}`, ids.tyre_invoices, a.invoiceId)
  }
  for (const x of c.maintenance_invoices ?? []) {
    missing(`maintenance bill ${x.id}`, ids.vehicles, x.vehicleId)
    missing(`maintenance bill ${x.id}`, ids.customers, x.customerId)
    for (const m of [x.supplierId, ...(x.items ?? []).map((i) => i.itemId)]) missing(`maintenance bill ${x.id}`, ids.maintenance_masters, m)
  }
  for (const p of c.adblue_payments ?? []) {
    missing(`AdBlue payment ${p.id}`, ids.adblue_vendors, p.vendorId)
    for (const a of p.allocations ?? []) missing(`AdBlue payment ${p.id}`, a.direct ? ids.adblue_entries : ids.adblue_purchases, a.purchaseId)
  }
  for (const a of c.vehicle_assignments ?? []) {
    missing(`assignment ${a.id}`, ids.vehicles, a.vehicleId)
    missing(`assignment ${a.id}`, ids.customers, a.customerId)
  }
  if (errors.length) throw new Error(`This backup can't be restored: ${errors.slice(0, 5).join("; ")}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ""}.`)
  return file
}

/** What restoring a file's Expense data would do to this browser's (owner, 2 Dec 2026). Changes nothing. */
export interface ExpenseRestorePlan {
  /** The file carries Expense data (an export from an app version without it can't replace this browser's). */
  present: boolean
  perCollection: { collection: ExpenseRestoreCollection; inFile: number; local: number; replaced: number; added: number; localOnly: number }[]
  /** This browser's Expense records the file doesn't have — removed by the restore (they're in the backup that downloads first). */
  localOnly: { collection: ExpenseRestoreCollection; id: string; label: string }[]
  /** Links the file can't satisfy — the restore is refused while any exist. */
  missing: string[]
  /** Broker names without a broker-list record (allowed by the shared database) — shown, restored as they are. */
  warnings: string[]
  figures: { file: ExpenseFigures; local: ExpenseFigures }
}

const restoreLabel = (k: ExpenseRestoreCollection, r: Record<string, unknown>): string => {
  if (k === "expenses") {
    const x = r as { section: keyof typeof EXPENSE_SECTIONS; entryType?: keyof typeof BROKER_ENTRY_LABEL | null; date: string; broker?: string; description?: string; amount: number; paidAmount: number }
    const what = x.section === "BROKER" ? `${BROKER_ENTRY_LABEL[x.entryType ?? "CHARGE"]}${x.broker ? ` · ${x.broker}` : ""}` : (EXPENSE_SECTIONS[x.section]?.title ?? x.section)
    return `${what} · ${x.date} · ₹${(x.entryType === "PAYMENT" ? x.paidAmount : x.amount).toFixed(2)}${x.description ? ` · ${x.description}` : ""}`
  }
  if (k === "brokers") return String(r.name)
  if (k === "expense_month_locks") return `${String(r.section ?? "All sections")} · ${String(r.month)}`
  if (k === "expense_import_batches") return String(r.sourceLabel)
  return `₹${Number(r.amount).toFixed(2)} · payment ${String(r.paymentId)} → ${String(r.billId)}`
}

const restoreSource = (file: BackupFile): ExpenseExport => file.collections as ExpenseExport
const localExpense = (): ExpenseExport => Object.fromEntries(EXPENSE_RESTORE_COLLECTIONS.map((k) => [k, readCollection(k)])) as ExpenseExport

export function expenseRestorePlan(file: BackupFile): ExpenseRestorePlan {
  const src = restoreSource(file)
  const local = localExpense()
  const perCollection: ExpenseRestorePlan["perCollection"] = []
  const localOnly: ExpenseRestorePlan["localOnly"] = []
  for (const k of EXPENSE_RESTORE_COLLECTIONS) {
    const inFile = (src[k] ?? []) as { id: string }[]
    const mine = (local[k] ?? []) as unknown as Record<string, unknown>[]
    const ids = new Set(inFile.map((x) => x.id))
    const own = mine.filter((x) => !ids.has(String(x.id)))
    perCollection.push({ collection: k, inFile: inFile.length, local: mine.length, replaced: mine.length - own.length, added: inFile.filter((x) => !mine.some((y) => y.id === x.id)).length, localOnly: own.length })
    for (const r of own) localOnly.push({ collection: k, id: String(r.id), label: restoreLabel(k, r) })
  }
  const { missing, warnings } = expenseLinkProblems(src)
  return { present: Array.isArray(file.collections.expenses), perCollection, localOnly, missing, warnings, figures: { file: expenseFigures(src), local: expenseFigures(local) } }
}

/**
 * Replaces all business data with the file's (the audit log and session stay). Expense (C-7) is kept as it is unless
 * `expenses` is given (owner, 2 Dec 2026): then the file's five Expense collections replace this browser's exactly as
 * they are in the file — never through the entry API, whose rules may refuse historical records. Refused (nothing
 * changed) when the file has no Expense data, a link is missing, or `confirmLocalOnly` isn't the number of this
 * browser's Expense records the file doesn't have. Call inside a storage transaction (all or nothing).
 */
export function restoreBackup(file: BackupFile, opts: { expenses?: { confirmLocalOnly: number } } = {}) {
  if (opts.expenses) {
    const plan = expenseRestorePlan(file)
    if (!plan.present) throw new Error("This file has no Expense data (exported by an app version without it) — this browser's Expense records were kept. Nothing was changed.")
    if (plan.missing.length)
      throw new Error(`The file's Expense records point to ${plan.missing.length} missing record${plan.missing.length === 1 ? "" : "s"}: ${plan.missing.slice(0, 5).join("; ")}${plan.missing.length > 5 ? " …" : ""}. Nothing was changed.`)
    if (opts.expenses.confirmLocalOnly !== plan.localOnly.length)
      throw new Error(`${plan.localOnly.length} Expense record${plan.localOnly.length === 1 ? "" : "s"} in this browser ${plan.localOnly.length === 1 ? "is" : "are"} not in the file — review and confirm their removal first. Nothing was changed.`)
  }
  clearAll()
  writeSettings(file.settings)
  for (const key of opts.expenses ? COLLECTION_KEYS : resettable) writeCollection(key, (file.collections[key] ?? []) as never)
  writeMeta({ version: SCHEMA_VERSION, seededAt: new Date().toISOString(), source: "RESTORED" })
  migrateStorage(true)
}
