/**
 * Vehicle Service → Maintenance on the shared database:  npm run check:maintenance-db
 * 20261202000100_maintenance_schema.sql (M1) and 20261202000200_maintenance_storage.sql (M2) on PostgreSQL (PGlite)
 * with every migration, a stand-in auth schema and a stand-in Supabase Storage (storage-standin.ts, including Supabase's
 * delete protection). Raw SQL as `authenticated` with each account's claims (RLS, triggers and deferred checks apply)
 * and as the database superuser (the SQL Editor). Never touches a real project.
 *   T-1  the migrations: preflight 35 / post-apply 36 / script 10, prerequisites, a second run, module_resource kept
 *   T-2  roles (owner, 4 Dec 2026; Adblue 6 Dec 2026 — M4; Tata Adblue none, 7 Dec 2026), as migrated: view / add /
 *        edit for Dev, Owner, Employee, EMP 1, Adblue; delete Owner / Dev only; Adblue never changes the lists and never
 *        reads the history; Tata Adblue nothing (tables, files, history, polling)
 *   T-3  invoices and items: at least one item, base = Σ prices, item ids never move, name snapshots, archived list entries
 *   T-4  tax: generated CGST / SGST / IGST / total = calculateTax for random amounts and rates
 *   T-5  company from the vehicle's assignment on the invoice date
 *   T-6  month locks (as Tyre)
 *   T-7  bills are never archived (no status); deletion: Owner / Dev only, with a reason, items and attachments with it
 *   T-8  attachments: types, size, path, limit 10, upload / confirm, Storage rules
 *   T-9  the file-cleanup queue: permanent deletion, expiry, claim / finish / retry, orphans, never deleted
 *   T-10 audit enforcement and reasons
 *   T-11 the duplicate-invoice warning lookup
 *   T-12 resets (05 Part A) and the rollback script 14
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { PGlite } from "@electric-sql/pglite"
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist"
import { calculateTax } from "@/domain/pricing"
import { todayISO } from "@/lib/format"
import { can as appCan } from "@/lib/permissions"
import type { Role } from "@/lib/types"
import { STORAGE_STANDIN } from "./storage-standin"

const MIG = new URL("../../../supabase/migrations/", import.meta.url)
const SCRIPTS = new URL("../../../supabase/scripts/", import.meta.url)
const RO = new URL("production-readonly/", SCRIPTS)
const M1 = "20261202000100_maintenance_schema.sql"
const M2 = "20261202000200_maintenance_storage.sql"
const M3 = "20261205000100_maintenance_discount.sql" // invoice discount, after GST (owner, 5 Dec 2026)
const M4 = "20261206000000_maintenance_adblue_profiles.sql" // Tata Adblue and Adblue in Maintenance (owner, 6 Dec 2026)
const M5 = "20261208000000_maintenance_adblue_list_add.sql" // Adblue adds suppliers / items (owner, 8 Dec 2026)
const read = (base: URL, f: string) => readFileSync(new URL(f, base), "utf8")

const KEYS = ["DEV", "OWNER", "EMP", "EMP1", "TATA", "ADBLUE"] as const
type Who = (typeof KEYS)[number]
const ROLE: Record<Who, string> = { DEV: "DEV", OWNER: "OWNER", EMP: "EMPLOYEE", EMP1: "EMP1", TATA: "TATA_ADBLUE", ADBLUE: "ADBLUE" }
const U = Object.fromEntries(KEYS.map((k, i) => [k, `00000000-0000-0000-0000-0000000000a${i + 1}`])) as Record<Who, string>
const P = Object.fromEntries(KEYS.map((k, i) => [k, `10000000-0000-0000-0000-0000000000a${i + 1}`])) as Record<Who, string>

type Db = PGlite
type Row = Record<string, unknown>
type Check = { check_no: number; check_name: string; expected: string; actual: string; status: string }
const stops = (rows: Check[]) => rows.filter((r) => r.status === "STOP").map((r) => `${r.check_no} ${r.check_name}: expected ${r.expected}, got ${r.actual}`)

async function build(filter: (f: string) => boolean, storage = true): Promise<Db> {
  const db = new PGlite({ extensions: { btree_gist } })
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create table auth.identities (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users (id), provider text, identity_data jsonb, created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;`)
  if (storage) await db.exec(STORAGE_STANDIN)
  for (const f of readdirSync(MIG).filter((f) => f.endsWith(".sql") && filter(f)).sort()) await db.exec(read(MIG, f))
  return db
}
const beforeMaintenance = (f: string) => f < M1

/** Everything a migration or a rollback can change (as expense-db.check.ts). */
const dbState = async (db: Db) => {
  const q = async (s: string) => (await db.query(s)).rows
  return JSON.stringify({
    fns: await q(`select p.oid::regprocedure::text f, md5(p.prosrc) m, p.proacl::text a from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname not in ('pg_catalog', 'information_schema') order by 1`),
    policies: await q(`select schemaname, tablename, policyname, cmd, qual, with_check from pg_policies order by 1, 2, 3`),
    tables: await q(`select schemaname, tablename from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1, 2`),
    constraints: await q(`select conrelid::regclass::text r, conname, pg_get_constraintdef(oid) d from pg_constraint where connamespace not in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace) and conrelid <> 0 order by 1, 2`),
    indexes: await q(`select schemaname, indexname, indexdef from pg_indexes where schemaname not in ('pg_catalog', 'information_schema') order by 1, 2`),
    triggers: await q(`select tgrelid::regclass::text r, tgname from pg_trigger where not tgisinternal order by 1, 2`),
    permissions: await q(`select role::text, permission from core.role_permissions order by 1, 2`),
  })
}

/* ---------------------------------------------------------------- SQL builders */
const lit = (s: string | null | undefined) => (s == null ? "null" : `'${s.replace(/'/g, "''")}'`)
const js = (o: unknown) => `${lit(JSON.stringify(o))}::jsonb`
/** A session's own audit event (the app writes one per change, in the same transaction). */
const ev = (action: string, type: string, id: string, o: { reason?: string; before?: unknown; after?: unknown } = {}) =>
  `insert into audit.events (actor_kind, actor_user_id, actor_role, action, module, record_type, record_id, label, before, after, reason)
   values ('SESSION', private.current_profile_id(), private.erp_role(), '${action}', 'Maintenance', ${lit(type)}, ${lit(id)}, '', ${o.before === undefined ? "null" : js(o.before)}, ${o.after === undefined ? "null" : js(o.after)}, ${lit(o.reason)});`
const sysEv = (action: string, module: string, type: string, id: string) =>
  `insert into audit.events (actor_kind, action, module, record_type, record_id, reason) values ('SYSTEM', '${action}', '${module}', '${type}', '${id}', ${action === "DELETED" ? "'Test cleanup'" : "null"});`

type Item = { id: string; itemId: string; name: string; price: number }
type Inv = { id: string; no: string; date: string; vehicle: string; customer: string | null; supplier: string; supplierName: string; items: Item[]; km?: number; taxType?: "CGST_SGST" | "IGST"; rate?: number; base?: number }
const sum = (items: Item[]) => Math.round(items.reduce((t, i) => t + i.price * 100, 0)) / 100
const invoiceRow = (i: Inv) =>
  `insert into ops.maintenance_invoices (id, invoice_no, date, vehicle_id, customer_id, office, supplier_id, supplier_name, service_km, tax_type, tax_rate, base_amount)
   values (${lit(i.id)}, ${lit(i.no)}, '${i.date}', ${lit(i.vehicle)}, ${lit(i.customer)}, ${i.customer ? "false" : "true"}, ${lit(i.supplier)}, ${lit(i.supplierName)}, ${i.km ?? 12000}, '${i.taxType ?? "CGST_SGST"}', ${i.rate ?? 18}, ${i.base ?? sum(i.items)});`
const itemRows = (invoiceId: string, items: Item[]) =>
  items.map((t, n) => `insert into ops.maintenance_invoice_items (id, invoice_id, line_no, item_id, item_name, price) values (${lit(t.id)}, ${lit(invoiceId)}, ${n}, ${lit(t.itemId)}, ${lit(t.name)}, ${t.price});`).join("\n")
const createInvoice = (i: Inv) => `${invoiceRow(i)}\n${itemRows(i.id, i.items)}\n${ev("CREATED", "Maintenance invoice", i.id, { after: { id: i.id, items: i.items.map((t) => ({ id: t.id })) } })}`

const reset05 = read(SCRIPTS, "05-clean-reset-preserve-profiles.sql")
const partA = reset05.slice(reset05.indexOf("\nbegin;") + 1, reset05.indexOf("\ncommit;") + 8).replace("TYPE-PROJECT-REF", "dqnoducqiootfvkzskhu")
const reset03Full = read(SCRIPTS, "03-reset-business-data.sql")
const reset03 = reset03Full.slice(reset03Full.indexOf("\nbegin;") + 1, reset03Full.indexOf("\ncommit;") + 8)

async function main() {
  const T = todayISO()
  const [ty, tm] = T.slice(0, 7).split("-").map(Number)
  const pad = (n: number) => String(n).padStart(2, "0")
  const MONTH_START = `${ty}-${pad(tm)}-01`
  const PREV = tm === 1 ? `${ty - 1}-12-15` : `${ty}-${pad(tm - 1)}-15` // a closed month for the Employee
  const PREV_END = tm === 1 ? `${ty - 1}-12-31` : new Date(Date.UTC(ty, tm - 1, 0)).toISOString().slice(0, 10)

  /* ================================================================ T-1 the migrations */
  {
    // Prerequisites: no Storage → M1 stops; no EMP 1 → M1 stops; M2 before M1 stops. Each changes nothing.
    const noStorage = await build(beforeMaintenance, false)
    await assert.rejects(noStorage.exec(read(MIG, M1)), /Supabase Storage .* is missing/, "M1 stops without Supabase Storage")
    await noStorage.exec("rollback")
    assert.equal((await noStorage.query<{ t: string | null }>(`select to_regclass('ops.maintenance_invoices')::text t`)).rows[0].t, null, "…nothing changed")
    await noStorage.close()
    // Order (review, 3 Dec 2026): Expense and EMP 1 check the exact text of the functions M1 extends, so M1 must come after
    // them — without them, M1 stops (and 35 says STOP).
    const noEmp1 = await build((f) => f < "20261129")
    const pre = (await noEmp1.exec(read(RO, "35-maintenance-preflight.sql"))).at(-1)!.rows as Check[]
    assert.ok(stops(pre).some((x) => x.startsWith("10 ")), "35 says STOP while EMP 1 is missing")
    await assert.rejects(noEmp1.exec(read(MIG, M1)), /apply the Expense migration \(20261128000000\) and the EMP 1 role and profile/, "M1 stops without EMP 1")
    await noEmp1.exec("rollback")
    assert.equal((await noEmp1.query<{ t: string | null }>(`select to_regclass('ops.maintenance_invoices')::text t`)).rows[0].t, null, "…nothing changed")
    const emptyDiag = (await noEmp1.exec(read(RO, "37-maintenance-assignment-diagnostic.sql"))).at(-1)!.rows as { status: string; detail: string }[]
    assert.deepEqual(emptyDiag.map((r) => r.status), ["SUMMARY"], "37 answers even with no vehicle at all…")
    assert.match(emptyDiag[0].detail, /^0 vehicles · 0 OK/, "…and says so")
    // The other findings: periods with a gap, none open but a cached customer, AdBlue entries in the gap and stamped wrong.
    await noEmp1.exec(`begin;
      insert into core.customers (id, code, company_code, name, short_name) values ('g_a', 'GA', 'VT', 'Gamma A', 'GammaA'), ('g_b', 'GB', 'VT', 'Gamma B', 'GammaB');
      insert into core.vehicles (id, reg_no, company_code, fuel_type, assigned_customer_id) values ('veh_g', 'TN01GG0001', 'VT', 'DIESEL', 'g_a');
      insert into core.vehicle_assignments (vehicle_id, customer_id, start_date, end_date, status) values
        ('veh_g', 'g_a', '2025-01-01', '2025-03-31', 'ENDED'), ('veh_g', 'g_b', '2025-05-01', '2025-06-30', 'ENDED');
      insert into fuel.adblue_entries (id, source, vehicle_id, customer_id, date, closing_km, quantity_litres, vendor_name, rate, payment_mode) values
        ('adb_gap', 'DIRECT', 'veh_g', 'g_a', '2025-04-15', 1000, 10, 'Pump', 90, 'CASH'),
        ('adb_stamp', 'DIRECT', 'veh_g', 'g_b', '2025-02-10', 900, 10, 'Pump', 90, 'CASH');
      ${sysEv("CREATED", "Customers", "Customer", "g_a")} ${sysEv("CREATED", "Customers", "Customer", "g_b")} ${sysEv("CREATED", "Vehicles", "Vehicle", "veh_g")}
      ${sysEv("CREATED", "AdBlue", "AdBlue entry", "adb_gap")} ${sysEv("CREATED", "AdBlue", "AdBlue entry", "adb_stamp")}
      commit;`)
    const gDiag = (await noEmp1.exec(read(RO, "37-maintenance-assignment-diagnostic.sql"))).at(-1)!.rows as { status: string; gap_count: number; fuel_outside_history: number; fuel_stamp_mismatch: number; cached_customer: string; open_assignment: string }[]
    assert.deepEqual(gDiag.map((r) => r.status), ["SUMMARY", "NO_OPEN_PERIOD, HISTORY_GAP, FUEL_OUTSIDE_HISTORY, FUEL_STAMP_MISMATCH"], "37: every other finding detected")
    assert.deepEqual([gDiag[1].gap_count, gDiag[1].fuel_outside_history, gDiag[1].fuel_stamp_mismatch, gDiag[1].cached_customer, gDiag[1].open_assignment], [1, 1, 1, "GammaA (g_a)", "none"], "…with the counts and company details")
    await noEmp1.close()
  }
  const db = await build(beforeMaintenance)
  {
    // Before M1 / M2 are applied (Production today), the app reads no Maintenance data instead of failing — so a vehicle
    // transfer's check and the business CSV export keep working if the app is deployed first (tables.ts).
    const { SPECS } = await import("@/lib/server/erp/tables")
    const sql = (async (text: string, params?: unknown[]) => (await db.query(text, params ?? [])).rows) as never
    for (const k of ["maintenance_masters", "maintenance_invoices"] as const) assert.deepEqual(await SPECS[k].load(sql, { extras: new Map() }), [], `${k}: none before the migration, no error`)
  }
  const runScript = async (base: URL, f: string) => (await db.exec(read(base, f))).at(-1)!.rows as Check[]
  assert.deepEqual(stops(await runScript(RO, "35-maintenance-preflight.sql")), [], "35 preflight: every CHECK OK before the migrations")
  await assert.rejects(db.exec(read(MIG, M2)), /apply 20261202000100_maintenance_schema.sql first/, "M2 before M1 stops")
  await db.exec("rollback")
  // Storage must be fully readable by the role running the migrations (no row level security in its way): a role
  // without BYPASSRLS can't run M1 or M2, and the check function says no for it (review, 3 Dec 2026).
  await db.exec(`create role limited_runner nologin; grant usage on schema core, ops, private, storage, audit, expense to limited_runner;
    grant select on core.role_permissions, storage.objects, storage.buckets to limited_runner;`)
  assert.equal(((await runScript(RO, "35-maintenance-preflight.sql")).find((r) => r.check_no === 13) as Check).status, "OK", "35 row 13 OK for the SQL Editor's role")
  await db.exec("set role limited_runner")
  await assert.rejects(db.exec(read(MIG, M1)), /can't read storage\.objects \/ storage\.buckets past their row level security/, "M1 refuses a role that can't see every Storage row")
  await db.exec("rollback")
  await db.exec("reset role")
  const moduleNames = ((await db.query(`select m[1] n from pg_proc, regexp_matches(prosrc, 'when ''([^'']+)'' then', 'g') m where oid = 'private.module_resource(text)'::regprocedure`)).rows as { n: string }[]).map((r) => r.n)
  const mapOf = async () => Object.fromEntries(await Promise.all([...moduleNames, "Maintenance", "Nope"].map(async (n) => [n, ((await db.query(`select private.module_resource($1) r`, [n])).rows[0] as { r: string }).r])))
  const mapBefore = await mapOf()
  assert.ok(moduleNames.length >= 13 && mapBefore.Tyre === "tyres" && mapBefore.Expense === "expenses" && mapBefore.Maintenance === "audit")
  const tyreRows = async () => JSON.stringify((await db.query(`select role::text, permission from core.role_permissions where permission like 'tyres%' order by 1, 2`)).rows)
  const tyreBefore = await tyreRows()
  await db.exec(read(MIG, M1))
  await db.exec("grant execute on function private.maintenance_storage_readable() to limited_runner; set role limited_runner")
  assert.equal((await db.query<{ ok: boolean }>(`select private.maintenance_storage_readable() ok`)).rows[0].ok, false, "the Storage check says no for a role without BYPASSRLS")
  await assert.rejects(db.exec(read(MIG, M2)), /can't read storage\.objects \/ storage\.buckets past their row level security/, "M2 refuses it too")
  await db.exec("rollback")
  await db.exec("reset role")
  assert.equal((await db.query<{ ok: boolean }>(`select private.maintenance_storage_readable() ok`)).rows[0].ok, true, "…and yes for the SQL Editor's role")
  await db.exec(read(MIG, M2))
  assert.equal(await tyreRows(), tyreBefore, "Tyre's permission rows unchanged by the migrations")
  const mapAfter = await mapOf()
  assert.deepEqual({ ...mapAfter, Maintenance: "audit" }, mapBefore, "module_resource: every existing mapping kept")
  assert.equal(mapAfter.Maintenance, "maintenance", "…and Maintenance added")
  for (const f of [M1, M2]) {
    await assert.rejects(db.exec(read(MIG, f)), /already applied/, `${f}: a second run stops`)
    await db.exec("rollback")
  }
  const post = await runScript(RO, "36-maintenance-post-apply.sql")
  assert.deepEqual(stops(post), [], "36 post-apply: every CHECK OK")
  assert.deepEqual(stops(await runScript(RO, "10-adblue-vendors-post-apply.sql")), [], "10: every deletable table classified (Maintenance: invoices / attachments Owner–Dev, items Owner–Dev + audited edit)")
  assert.deepEqual(stops(await runScript(RO, "35-maintenance-preflight.sql")).map((s) => s.split(" ")[0]), ["11", "14", "15", "21"], "35 after applying: STOP only on module_resource / changed_modules already extended and on not applied yet")
  // The discount (M3) after 36: additive; a second run stops.
  await db.exec(read(MIG, M3))
  await assert.rejects(db.exec(read(MIG, M3)), /already applied/, `${M3}: a second run stops`)
  await db.exec("rollback")
  assert.deepEqual(stops(await runScript(RO, "36-maintenance-post-apply.sql")), [], "36 still OK after the discount migration")
  // Adblue's access (M4, owner 6 Dec 2026; Tata Adblue none, 7 Dec 2026), after 36 — as on Production. From here on the
  // roles are as M4 leaves them.
  await db.exec(read(MIG, M4))
  assert.deepEqual(stops(await runScript(RO, "40-maintenance-adblue-post-apply.sql")), [], "40 post-apply (M4): every CHECK OK")
  assert.deepEqual(stops(await runScript(RO, "36-maintenance-post-apply.sql")).map((x) => x.split(" ")[0]), ["3", "7", "18"], "36 after M4: only its permission-row, rule-count and AdBlue checks show M4's additions")
  // Adblue adds list entries (M5, owner 8 Dec 2026): after M4; a second run stops; 42 OK, 40 still OK, 36 unchanged.
  await db.exec(read(MIG, M5))
  await assert.rejects(db.exec(read(MIG, M5)), /already applied/, `${M5}: a second run stops`)
  await db.exec("rollback")
  assert.deepEqual(stops(await runScript(RO, "42-maintenance-adblue-list-add-post-apply.sql")), [], "42 post-apply (M5): every CHECK OK")
  assert.deepEqual(stops(await runScript(RO, "43-maintenance-adblue-list-add-verify.sql")), [], "43 verification (M5): every CHECK OK — access per role, no row written by M5")
  assert.deepEqual(stops(await runScript(RO, "40-maintenance-adblue-post-apply.sql")), [], "40 still OK after M5")
  assert.deepEqual(stops(await runScript(RO, "36-maintenance-post-apply.sql")).map((x) => x.split(" ")[0]), ["3", "7", "18"], "36 after M5: the same three as after M4")

  /* ---------------------------------------------------------------- accounts, customers, vehicles, assignments */
  await db.exec(`
    insert into auth.users values ${KEYS.map((k) => `('${U[k]}', '${k.toLowerCase()}@example.com')`).join(", ")};
    insert into public.profiles (id, user_id, email, full_name, role, status, activated_at) values
      ${KEYS.map((k) => `('${P[k]}', '${U[k]}', '${k.toLowerCase()}@example.com', '${k}', '${ROLE[k]}', 'ACTIVE', now())`).join(",\n      ")};
    ${KEYS.map((k) => sysEv("CREATED", "Accounts", "User account", P[k])).join("\n")}
    insert into core.customers (id, code, company_code, name, short_name) values ('cus_a', 'A', 'VT', 'Minda', 'Minda'), ('cus_b', 'B', 'VT', 'Jamna', 'Jamna');
    insert into core.vehicles (id, reg_no, company_code, fuel_type) values ('veh_1', 'TN01AA0001', 'VT', 'DIESEL'), ('veh_2', 'TN01AA0002', 'VT', 'DIESEL'), ('veh_3', 'TN01AA0003', 'VT', 'DIESEL');
    -- veh_1: Minda until the end of last month, Jamna from this month; veh_2: an assignment with no customer; veh_3: none.
    insert into core.vehicle_assignments (vehicle_id, customer_id, start_date, end_date, status) values
      ('veh_1', 'cus_a', '2025-01-01', '${PREV_END}', 'ENDED'), ('veh_1', 'cus_b', '${MONTH_START}', null, 'ACTIVE'), ('veh_2', null, '2025-01-01', null, 'ACTIVE');
    ${["cus_a", "cus_b"].map((c) => sysEv("CREATED", "Customers", "Customer", c)).join("\n")}
    ${["veh_1", "veh_2", "veh_3"].map((v) => sysEv("CREATED", "Vehicles", "Vehicle", v)).join("\n")}
  `)
  /** Raw SQL in one transaction, as `who` (RLS) or the superuser (null). T = the shape of the last statement's rows. */
  const sqlAs = async <T extends Row = Row>(who: Who | null, text: string): Promise<T[]> => {
    await db.exec("begin")
    try {
      if (who) await db.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${U[who]}', true);`)
      const r = (await db.exec(text)).at(-1)?.rows ?? []
      await db.exec("commit")
      return r as T[]
    } catch (e) {
      await db.exec("rollback").catch(() => undefined)
      throw e
    }
  }
  const one = async (text: string) => (await db.query(text)).rows[0] as Row
  const count = async (text: string) => Number(Object.values(await one(text))[0])

  /* ================================================================ T-2 roles, as migrated (owner, 4 Dec 2026) */
  // Dev and the Owner: view / add / edit / delete; the Employee and EMP 1: view / add / edit, never delete; the AdBlue
  // profiles: nothing — and the database agrees with the app (permissions.ts can()), action by action.
  const MATRIX: Record<Who, { v: boolean; c: boolean; e: boolean; d: boolean }> = {
    DEV: { v: true, c: true, e: true, d: true },
    OWNER: { v: true, c: true, e: true, d: true },
    EMP: { v: true, c: true, e: true, d: false },
    EMP1: { v: true, c: true, e: true, d: false },
    TATA: { v: false, c: false, e: false, d: false },
    ADBLUE: { v: true, c: true, e: true, d: false },
  }
  for (const k of KEYS) {
    const r = (await sqlAs(k, `select private.can('maintenance', 'view') v, private.can('maintenance', 'create') c, private.can('maintenance', 'edit') e, private.can('maintenance', 'delete') d`))[0]
    assert.deepEqual(r, MATRIX[k], `${k}: maintenance view / create / edit / delete`)
    for (const resource of ["maintenance", "tyres"] as const)
      for (const action of ["view", "create", "edit", "delete"] as const) {
        const dbSays = (await sqlAs(k, `select private.can('${resource}', '${action}') x`))[0].x
        assert.equal(dbSays, appCan(ROLE[k] as Role, resource, action), `${k} ${resource}:${action} — database = app`)
      }
  }
  assert.deepEqual((await db.query(`select role::text r, permission p from core.role_permissions where permission like 'maintenance%' order by 1, 2`)).rows, [
    { r: "ADBLUE", p: "maintenance:create" }, { r: "ADBLUE", p: "maintenance:edit" }, { r: "ADBLUE", p: "maintenance:view" },
    { r: "EMP1", p: "maintenance:*" }, { r: "EMPLOYEE", p: "maintenance:*" }, { r: "OWNER", p: "maintenance:*" },
  ].sort((a, b) => a.r.localeCompare(b.r) || a.p.localeCompare(b.p)), "the Maintenance permission rows (Dev holds *): M1's three, M4's three (Adblue — never Tata Adblue)")
  // Every Maintenance role reads the lists (Adblue too, M4); Tata Adblue reads nothing. Adblue adds entries (M5, owner
  // 8 Dec 2026); Tata Adblue adds none; neither renames / archives / restores one or reads the history.
  await sqlAs("DEV", `insert into ops.maintenance_masters (id, kind, name) values ('sup_dev', 'SUPPLIER', 'Dev Workshop'); ${ev("CREATED", "Maintenance supplier", "sup_dev")}`)
  for (const k of KEYS) assert.equal((await sqlAs<{ n: number }>(k, `select count(*)::int n from ops.maintenance_masters`))[0].n, k === "TATA" ? 0 : 1, `${k}: ${k === "TATA" ? "reads no Maintenance row" : "reads the lists"}`)
  for (const k of ["TATA", "ADBLUE"] as const) {
    const add = `insert into ops.maintenance_masters (id, kind, name) values ('sup_${k}', 'SUPPLIER', 'New ${k}'); ${ev("CREATED", "Maintenance supplier", `sup_${k}`)}`
    if (k === "TATA") await assert.rejects(sqlAs(k, add), /row-level security|row level security/, `${k}: adds no list entry`)
    else {
      await sqlAs(k, add) // M5
      await assert.rejects(sqlAs(k, `insert into ops.maintenance_masters (id, kind, name) values ('sup_noev', 'SUPPLIER', 'No event')`), /audit/i, `${k}: a list entry needs its audit event`)
    }
    for (const id of ["sup_dev", "sup_ADBLUE"]) {
      assert.deepEqual(await sqlAs(k, `update ops.maintenance_masters set name = 'Renamed' where id = '${id}' returning id`), [], `${k}: renames no list entry (${id})`)
      assert.deepEqual(await sqlAs(k, `update ops.maintenance_masters set status = 'ARCHIVED' where id = '${id}' returning id`), [], `${k}: archives no list entry (${id})`)
    }
    assert.equal((await sqlAs(k, `select count(*)::int n from audit.events where module = 'Maintenance'`))[0].n, 0, `${k}: no Maintenance history (no audit permission)`)
    assert.equal((await sqlAs(k, `select m from private.changed_modules(now() - interval '1 hour') m`)).some((x) => x.m === "Maintenance"), k === "ADBLUE", `${k}: polling ${k === "ADBLUE" ? "names Maintenance (its screens refresh)" : "never names Maintenance"}`)
    if (k === "ADBLUE") await sqlAs(k, `select private.maintenance_expire_pending()`) // upload expiry: any Maintenance role
    else {
      await assert.rejects(sqlAs(k, `select private.maintenance_expire_pending()`), /Maintenance access is required/, `${k}: no upload expiry`)
      await assert.rejects(sqlAs(k, ev("UPDATED", "Maintenance invoice", "forged")), /row-level security|row level security/, `${k}: can't write a Maintenance audit event`)
    }
  }
  for (const k of ["EMP", "EMP1", "TATA", "ADBLUE"] as const) await assert.rejects(sqlAs(k, `select * from private.maintenance_purge_claim(1)`), /can't remove maintenance files/, `${k}: no file cleanup (delete)`)
  for (const k of ["DEV", "OWNER", "EMP", "EMP1"] as const) {
    assert.equal((await sqlAs(k, `select count(*)::int n from audit.events where module = 'Maintenance'`))[0].n, 2, `${k} sees the history (Dev's entry and Adblue's)`)
    assert.ok((await sqlAs(k, `select m from private.changed_modules(now() - interval '1 hour') m`)).some((x) => x.m === "Maintenance"), `…and polling names Maintenance to ${k}`)
  }

  /* ================================================================ T-3 lists, invoices and items */
  // Lists: any Maintenance role adds and edits (each with its event); names unique (spaces / case ignored); never deleted.
  await sqlAs("EMP", `
    insert into ops.maintenance_masters (id, kind, name) values ('sup_1', 'SUPPLIER', 'Balaji Electricals'), ('sup_2', 'SUPPLIER', 'Vel Diesel Services'), ('sup_old', 'SUPPLIER', 'Old Town Motors');
    insert into ops.maintenance_masters (id, kind, name) values ('itm_1', 'ITEM', 'Battery replacement'), ('itm_2', 'ITEM', 'Engine oil change'), ('itm_3', 'ITEM', 'Brake pads');
    ${["sup_1", "sup_2", "sup_old"].map((id) => ev("CREATED", "Maintenance supplier", id)).join("\n")}
    ${["itm_1", "itm_2", "itm_3"].map((id) => ev("CREATED", "Maintenance item", id)).join("\n")}`)
  await sqlAs("EMP1", `update ops.maintenance_masters set status = 'ARCHIVED' where id = 'sup_old'; ${ev("ARCHIVED", "Maintenance supplier", "sup_old")}`)
  await assert.rejects(sqlAs("OWNER", `insert into ops.maintenance_masters (id, kind, name) values ('sup_dup', 'SUPPLIER', '  balaji   ELECTRICALS '); ${ev("CREATED", "Maintenance supplier", "sup_dup")}`), /maintenance_masters_name_key/, "list names unique, spaces / case ignored")
  for (const k of ["OWNER", "EMP"] as const) await assert.rejects(sqlAs(k, `delete from ops.maintenance_masters where id = 'sup_2'`), /permission denied/, `${k}: list entries are never deleted`)
  await assert.rejects(sqlAs("TATA", `insert into ops.maintenance_masters (id, kind, name) values ('sup_x', 'SUPPLIER', 'X'); ${ev("CREATED", "Maintenance supplier", "sup_x")}`), /row-level security|row level security/, "TATA: adds nothing")
  await assert.rejects(sqlAs("ADBLUE", `insert into ops.maintenance_masters (id, kind, name) values ('sup_x', 'SUPPLIER', ' balaji ELECTRICALS'); ${ev("CREATED", "Maintenance supplier", "sup_x")}`), /maintenance_masters_name_key/, "ADBLUE: adds entries (M5), names still unique")

  const I1: Item = { id: "li_1", itemId: "itm_1", name: "Battery replacement", price: 8500 }
  const I2: Item = { id: "li_2", itemId: "itm_2", name: "Engine oil change", price: 1499.99 }
  const inv1: Inv = { id: "mnt_1", no: "SE-1180", date: T, vehicle: "veh_1", customer: "cus_b", supplier: "sup_1", supplierName: "Balaji Electricals", items: [I1, I2] }
  await sqlAs("EMP", createInvoice(inv1))
  const r1 = await one(`select base_amount, cgst, sgst, igst, total_amount from ops.maintenance_invoices where id = 'mnt_1'`)
  const t1 = calculateTax(9999.99, 18, true)
  assert.deepEqual({ ...r1, base_amount: Number(r1.base_amount), cgst: Number(r1.cgst), sgst: Number(r1.sgst), igst: Number(r1.igst), total_amount: Number(r1.total_amount) },
    { base_amount: 9999.99, cgst: t1.cgst, sgst: t1.sgst, igst: 0, total_amount: t1.total }, "Employee creates an invoice: base = Σ items, tax generated as calculateTax")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", items: [] })), /at least one item/, "an invoice needs at least one item")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", items: [{ ...I1, id: "li_x" }], base: 9000 })), /add up to 8500.00 but its base amount is 9000.00/, "base amount = Σ item prices")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", supplierName: "Balaji Electrical Works", items: [{ ...I1, id: "li_x" }] })), /current name \("Balaji Electricals"\)/, "the supplier name must be the list entry's current name")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", items: [{ ...I1, id: "li_x", name: "Battery" }] })), /item's current name/, "an item name must be the list entry's current name")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", supplier: "sup_old", supplierName: "Old Town Motors", items: [{ ...I1, id: "li_x" }] })), /archived: restore it in the list/, "an archived supplier is refused for a new invoice")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", items: [{ ...I1, id: "li_x", price: -1 }], base: -1 })), /check constraint/, "no negative price")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", km: "'1.5'" as never, items: [{ ...I1, id: "li_x" }] })), /check constraint/, "Service KM is a whole number (a text parameter)")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", km: 1.5, items: [{ ...I1, id: "li_x" }] })), /check constraint/, "…refused, never rounded (a numeric literal)")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt_x", no: "X1", rate: 18.125, items: [{ ...I1, id: "li_x" }] })), /check constraint/, "a tax rate with 3 decimals is refused, never rounded")
  await assert.rejects(sqlAs("EMP", createInvoice({ ...inv1, id: "mnt/../x", no: "X1", items: [{ ...I1, id: "li_x" }] })), /check constraint/, "an invoice id is a plain token (it is part of every Storage path)")
  // Renames never change saved names; re-saving with the same entry keeps the stored name.
  await sqlAs("EMP", `update ops.maintenance_masters set name = 'Balaji Auto Electricals' where id = 'sup_1'; ${ev("UPDATED", "Maintenance supplier", "sup_1")}
    update ops.maintenance_masters set name = 'Battery (new)' where id = 'itm_1'; ${ev("UPDATED", "Maintenance item", "itm_1")}`)
  assert.deepEqual(await one(`select i.supplier_name, (select item_name from ops.maintenance_invoice_items where id = 'li_1') item_name from ops.maintenance_invoices i where id = 'mnt_1'`),
    { supplier_name: "Balaji Electricals", item_name: "Battery replacement" }, "a rename never changes a saved invoice")
  await sqlAs("EMP", `update ops.maintenance_invoices set remarks = 'Checked' where id = 'mnt_1'; ${ev("UPDATED", "Maintenance invoice", "mnt_1")}`)
  await assert.rejects(sqlAs("EMP", `update ops.maintenance_invoices set supplier_name = 'Balaji Auto Electricals' where id = 'mnt_1'; ${ev("UPDATED", "Maintenance invoice", "mnt_1", { reason: "Rename" })}`), /never changes/, "re-selecting the same supplier never overwrites the stored name")
  await assert.rejects(sqlAs("EMP", `update ops.maintenance_invoice_items set item_name = 'Battery (new)' where id = 'li_1'; ${ev("UPDATED", "Maintenance invoice", "mnt_1", { reason: "Rename" })}`), /never changes/, "…nor an item's")
  await assert.rejects(sqlAs("EMP", `update ops.maintenance_invoice_items set invoice_id = 'mnt_1', id = 'li_moved' where id = 'li_2'; ${ev("UPDATED", "Maintenance invoice", "mnt_1", { reason: "Move" })}`), /never moves/, "an item never moves")

  /* ================================================================ T-4 tax: the database = calculateTax */
  {
    let seed = 20261202
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    const cases: { base: number; rate: number; type: "CGST_SGST" | "IGST" }[] = [
      { base: 0, rate: 18, type: "CGST_SGST" }, { base: 0.01, rate: 18, type: "CGST_SGST" }, { base: 0.05, rate: 10, type: "CGST_SGST" }, { base: 100.1, rate: 18, type: "IGST" },
      { base: 8647.83, rate: 18, type: "CGST_SGST" }, { base: 9999999999.99, rate: 28, type: "CGST_SGST" }, { base: 9999999999.99, rate: 100, type: "IGST" }, { base: 1234.5, rate: 0.25, type: "CGST_SGST" },
    ]
    for (let n = 0; n < 400; n++) cases.push({ base: Math.round(rnd() * 1e9) / 100, rate: Math.round(rnd() * 2800) / 100, type: rnd() < 0.5 ? "CGST_SGST" : "IGST" })
    await sqlAs(null, cases.map((c, n) => `${invoiceRow({ id: `tax_${n}`, no: `T${n}`, date: PREV, vehicle: "veh_3", customer: null, supplier: "sup_2", supplierName: "Vel Diesel Services", taxType: c.type, rate: c.rate, base: c.base, items: [] })}
      insert into ops.maintenance_invoice_items (id, invoice_id, line_no, item_id, item_name, price) values ('tax_li_${n}', 'tax_${n}', 0, 'itm_2', 'Engine oil change', ${c.base});
      ${sysEv("CREATED", "Maintenance", "Maintenance invoice", `tax_${n}`)}`).join("\n"))
    const rows = (await db.query(`select id, cgst, sgst, igst, total_amount from ops.maintenance_invoices where id like 'tax_%'`)).rows as Row[]
    const byId = new Map(rows.map((r) => [r.id as string, r]))
    cases.forEach((c, n) => {
      const r = byId.get(`tax_${n}`)!
      const t = calculateTax(c.base, c.rate, c.type === "CGST_SGST")
      assert.deepEqual([Number(r.cgst), Number(r.sgst), Number(r.igst), Number(r.total_amount)], [t.cgst, t.sgst, t.igst, t.total], `tax for ${c.base} at ${c.rate}% ${c.type}`)
    })
    await assert.rejects(sqlAs(null, `${invoiceRow({ id: "tax_big", no: "TB", date: PREV, vehicle: "veh_3", customer: null, supplier: "sup_2", supplierName: "Vel Diesel Services", base: 10000000000, items: [] })}`), /check constraint/, "base amount capped at ₹9,99,99,99,999.99")
    await assert.rejects(sqlAs(null, `update ops.maintenance_invoices set tax_rate = 100.01 where id = 'tax_0'`), /check constraint/, "tax rate 0–100")
    await assert.rejects(sqlAs(null, `update ops.maintenance_invoices set tax_type = 'VAT' where id = 'tax_0'`), /check constraint/, "tax type CGST + SGST or IGST")
  }

  /* ================================================================ T-5 company from the assignment on the invoice date */
  const mk = (id: string, o: Partial<Inv>): Inv => ({ id, no: id.toUpperCase(), date: T, vehicle: "veh_1", customer: "cus_b", supplier: "sup_2", supplierName: "Vel Diesel Services", items: [{ id: `${id}_li`, itemId: "itm_2", name: "Engine oil change", price: 1000 }], ...o })
  await sqlAs("OWNER", createInvoice(mk("co_1", { date: PREV, customer: "cus_a" })))
  await assert.rejects(sqlAs("OWNER", createInvoice(mk("co_2", { date: PREV, customer: "cus_b" }))), /belongs to customer cus_a/, "last month veh_1 was Minda's: Jamna refused")
  await assert.rejects(sqlAs("EMP", createInvoice(mk("co_3", { customer: null }))), /belongs to customer cus_b/, "Office refused while the vehicle has a customer")
  await assert.rejects(sqlAs("EMP", createInvoice(mk("co_4", { vehicle: "veh_2", customer: "cus_a" }))), /no customer on/, "an assignment with no customer → Office only")
  await sqlAs("EMP", createInvoice(mk("co_5", { vehicle: "veh_2", customer: null })))
  await sqlAs("EMP", createInvoice(mk("co_6", { vehicle: "veh_3", customer: null })))
  await assert.rejects(sqlAs("EMP", `update ops.maintenance_invoices set customer_id = 'cus_a', office = false where id = 'co_5'; ${ev("UPDATED", "Maintenance invoice", "co_5", { reason: "Fix company" })}`), /no customer on/, "changing the company is checked again")
  // A vehicle with NO assignment row: the app infers its customer (periodsOf → inferAssignments); the database accepts
  // the app's answer rather than contradicting it (review, 3 Dec 2026) — and 37 lists such vehicles.
  await sqlAs("EMP", createInvoice(mk("co_7", { vehicle: "veh_3", customer: "cus_a" })))
  await sqlAs("EMP", `update ops.maintenance_invoices set customer_id = null, office = true where id = 'co_7'; ${ev("UPDATED", "Maintenance invoice", "co_7", { reason: "Office after all" })}`)
  // 37 is ONE statement (the SQL Editor shows its rows) and always answers: a SUMMARY row, then one row per vehicle.
  const diagRun = await db.exec(read(RO, "37-maintenance-assignment-diagnostic.sql"))
  assert.equal(diagRun.length, 1, "37 is a single SELECT")
  const diag = diagRun[0].rows as { status: string; vehicle_id: string | null; cached_customer: string | null; open_assignment: string | null; detail: string }[]
  assert.equal(diag[0].status, "SUMMARY")
  assert.match(diag[0].detail, /^3 vehicles · 1 OK · NO_HISTORY 1 · CACHE_MISMATCH 1 · NO_OPEN_PERIOD 0 · HISTORY_GAP 0 · FUEL_OUTSIDE_HISTORY 0 · FUEL_STAMP_MISMATCH 0 · assignment rows 3$/, "37 SUMMARY counts")
  assert.deepEqual(diag.slice(1).map((r) => `${r.status} ${r.vehicle_id}`), ["CACHE_MISMATCH veh_1", "NO_HISTORY veh_3", "OK veh_2"],
    "37: veh_1's cached customer (none) differs from its open assignment; veh_3 has no assignment history; veh_2 is consistent")
  assert.deepEqual([diag[1].cached_customer, diag[1].open_assignment], ["none", `Jamna (cus_b) since ${MONTH_START}`], "…with readable company details")

  /* ================================================================ T-6 month locks (as Tyre) */
  await assert.rejects(sqlAs("EMP", createInvoice(mk("ml_1", { date: PREV, customer: "cus_a" }))), /row-level security|row level security/, "Employee: no new invoice in a closed month")
  assert.deepEqual(await sqlAs("EMP", `update ops.maintenance_invoices set remarks = 'x' where id = 'co_1' returning id`), [], "Employee: a closed month's invoice can't be edited")
  await assert.rejects(sqlAs("EMP1", `update ops.maintenance_invoices set date = '${PREV}', customer_id = 'cus_a' where id = 'mnt_1' returning id`), /row-level security|row level security/, "EMP 1: an invoice can't be moved into a closed month")
  await sqlAs("OWNER", `update ops.maintenance_invoices set remarks = 'Owner note' where id = 'co_1'; ${ev("UPDATED", "Maintenance invoice", "co_1")}`)
  assert.equal((await one(`select remarks from ops.maintenance_invoices where id = 'co_1'`)).remarks, "Owner note", "the Owner changes any month")

  /* ================================================================ T-7 no archive; deletion is the Owner's and Dev's */
  assert.equal(await count(`select count(*) from information_schema.columns where table_schema = 'ops' and table_name = 'maintenance_invoices' and column_name in ('status', 'archived_at', 'archive_reason')`), 0, "a bill has no archive status")
  for (const k of ["EMP", "EMP1"] as const) {
    assert.deepEqual(await sqlAs(k, `delete from ops.maintenance_invoices where id = 'co_6' returning id`), [], `${k}: deletes no bill`)
    await assert.rejects(sqlAs(k, ev("DELETED", "Maintenance invoice", "co_6", { reason: "Try" })), /row-level security|row level security/, `${k}: not even its DELETED event`)
  }
  for (const k of ["TATA", "ADBLUE"] as const) assert.deepEqual(await sqlAs(k, `delete from ops.maintenance_invoices where id = 'co_6' returning id`), [], `${k}: deletes no bill`)
  await assert.rejects(sqlAs("OWNER", `delete from ops.maintenance_invoices where id = 'co_6'; ${ev("DELETED", "Maintenance invoice", "co_6")}`), /reason \(at least 3 characters\) is required on its DELETED event/, "a deletion needs a reason")
  await sqlAs("OWNER", `delete from ops.maintenance_invoices where id = 'co_6'; ${ev("DELETED", "Maintenance invoice", "co_6", { reason: "Entered by mistake", before: { id: "co_6", items: [{ id: "co_6_li" }] } })}`)
  assert.equal(await count(`select count(*) from ops.maintenance_invoices where id = 'co_6'`) + await count(`select count(*) from ops.maintenance_invoice_items where invoice_id = 'co_6'`), 0, "the Owner deletes a bill: it and its items are gone")
  assert.deepEqual(await one(`select e.actor_role::text r, e.reason, e.before -> 'items' -> 0 ->> 'id' item, e.actor_user_id = '${P.OWNER}' who, e.at is not null at from audit.events e where e.record_id = 'co_6' and e.action = 'DELETED'`),
    { r: "OWNER", reason: "Entered by mistake", item: "co_6_li", who: true, at: true }, "…its DELETED event keeps who, when, why and the bill")

  /* ================================================================ T-8 attachments */
  const att = (id: string, inv: string, o: { ext?: string; mime?: string; size?: number; path?: string } = {}) => {
    const ext = o.ext ?? "jpg"
    return `insert into ops.maintenance_attachments (id, invoice_id, file_ext, mime_type, storage_path, file_name, size_bytes)
      values ('${id}', '${inv}', '${ext}', '${o.mime ?? (ext === "pdf" ? "application/pdf" : ext === "png" ? "image/png" : "image/jpeg")}', ${lit(o.path ?? `invoices/${inv}/${id}.${ext}`)}, 'Bill photo ${id}.${ext}', ${o.size ?? 2048});
      ${ev("CREATED", "Maintenance attachment", id)}`
  }
  /** What the Storage API does for an upload (insert as the user, RLS on), then the app's confirm. */
  const upload = (inv: string, id: string, ext = "jpg", size = 2048, mime = "image/jpeg") =>
    `insert into storage.objects (bucket_id, name, owner, metadata) values ('maintenance-bills', 'invoices/${inv}/${id}.${ext}', auth.uid(), '{"size": ${size}, "mimetype": "${mime}"}') returning name`
  const confirm = (id: string) => `update ops.maintenance_attachments set status = 'STORED' where id = '${id}'; ${ev("UPDATED", "Maintenance attachment", id)}`
  /** What the Storage API does for remove() (its own setting lifts Supabase's SQL-delete protection; RLS still applies). */
  const storageRemove = (paths: string[]) => `select set_config('storage.allow_delete_query', 'true', true); delete from storage.objects where bucket_id = 'maintenance-bills' and name in (${paths.map(lit).join(", ")}) returning name`

  await assert.rejects(sqlAs("EMP", att("a_bad", "mnt_1", { ext: "gif", mime: "image/gif" })), /check constraint/, "only JPG / PNG / PDF")
  await assert.rejects(sqlAs("EMP", att("a_bad", "mnt_1", { ext: "pdf", mime: "image/png" })), /check constraint/, "extension and type agree")
  await assert.rejects(sqlAs("EMP", att("a_bad", "mnt_1", { size: 10485761 })), /check constraint/, "at most 10 MB")
  await assert.rejects(sqlAs("EMP", att("a_bad", "mnt_1", { path: "invoices/mnt_1/Battery bill.jpg" })), /check constraint/, "the path is built from ids, never the file name")
  await assert.rejects(sqlAs("TATA", att("a_bad", "mnt_1")), /row-level security|row level security/, "Tata Adblue: no attachments")
  await assert.rejects(sqlAs("EMP", `insert into ops.maintenance_attachments (id, invoice_id, file_ext, mime_type, storage_path, file_name, size_bytes, uploaded_by)
    values ('a_spoof', 'mnt_1', 'jpg', 'image/jpeg', 'invoices/mnt_1/a_spoof.jpg', 'x.jpg', 10, '${P.OWNER}'); ${ev("CREATED", "Maintenance attachment", "a_spoof")}`), /row-level security|row level security/, "an upload is recorded as its own uploader")
  await sqlAs("EMP", att("a_1", "mnt_1"))
  await assert.rejects(sqlAs("EMP", confirm("a_1")), /not been uploaded yet/, "confirm needs the file in Storage")
  await assert.rejects(sqlAs("EMP1", upload("mnt_1", "a_1")), /row-level security|row level security/, "only the uploader may upload to a PENDING path")
  await assert.rejects(sqlAs("EMP", upload("mnt_1", "a_ghost")), /row-level security|row level security/, "no upload to a path without an attachment row")
  await sqlAs("EMP", upload("mnt_1", "a_1", "jpg", 999))
  await assert.rejects(sqlAs("EMP", confirm("a_1")), /does not match/, "the stored file must match the recorded size")
  await sqlAs(null, `select set_config('storage.allow_delete_query', 'true', true); delete from storage.objects where name = 'invoices/mnt_1/a_1.jpg'`)
  await sqlAs("EMP", upload("mnt_1", "a_1"))
  assert.deepEqual(await sqlAs("EMP1", `update ops.maintenance_attachments set status = 'STORED' where id = 'a_1' returning id`), [], "only the uploader completes the upload")
  await sqlAs("EMP", confirm("a_1"))
  assert.equal(await count(`select count(*) from ops.maintenance_attachments where id = 'a_1' and status = 'STORED' and stored_at is not null`), 1, "STORED once the file is there")
  assert.deepEqual(await sqlAs("EMP", `update ops.maintenance_attachments set file_name = 'renamed.jpg' where id = 'a_1' returning id`), [], "a stored attachment never changes")
  await assert.rejects(sqlAs(null, `update ops.maintenance_attachments set status = 'PENDING' where id = 'a_1'; ${sysEv("UPDATED", "Maintenance", "Maintenance attachment", "a_1")}`), /never changes status/, "…not even from the SQL Editor")
  await assert.rejects(sqlAs("EMP", upload("mnt_1", "a_1")), /row-level security|row level security|duplicate key/, "a stored file is never overwritten")
  // Storage reads: Maintenance roles read stored files; the AdBlue profiles nothing.
  assert.equal((await sqlAs("EMP1", `select count(*)::int n from storage.objects where bucket_id = 'maintenance-bills'`))[0].n, 1, "EMP 1 reads a stored bill (signed links need this)")
  assert.equal((await sqlAs("TATA", `select count(*)::int n from storage.objects where bucket_id = 'maintenance-bills'`))[0].n, 0, "Tata Adblue reads no bill")
  assert.equal((await sqlAs("TATA", `select count(*)::int n from ops.maintenance_invoices`))[0].n, 0, "…and no invoice")
  assert.ok((await sqlAs<{ n: number }>("ADBLUE", `select count(*)::int n from storage.objects where bucket_id = 'maintenance-bills'`))[0].n > 0, "Adblue reads the bill files (M4)")
  assert.ok((await sqlAs<{ n: number }>("ADBLUE", `select count(*)::int n from ops.maintenance_invoices`))[0].n > 0, "Adblue reads every customer's bills (M4)")
  // The bucket: private, 10 MB, three types.
  assert.deepEqual(await one(`select public, file_size_limit::int, allowed_mime_types from storage.buckets where id = 'maintenance-bills'`), { public: false, file_size_limit: 10485760, allowed_mime_types: ["image/jpeg", "image/png", "application/pdf"] })
  // Limit 10 live (PENDING + STORED); EXPIRED frees a slot.
  await sqlAs("EMP", Array.from({ length: 9 }, (_, n) => att(`a_p${n}`, "mnt_1", { ext: n % 2 ? "png" : "pdf" })).join("\n"))
  await assert.rejects(sqlAs("EMP", att("a_11", "mnt_1")), /at most 10 attachments/, "the 11th attachment is refused")

  /* ================================================================ T-9 the file-cleanup queue */
  // Expiry: unfinished uploads older than 24 h expire (SYSTEM event) and are queued; the slot frees.
  assert.equal((await sqlAs("EMP", `select private.maintenance_expire_pending() n`))[0].n, 0, "nothing to expire yet")
  await sqlAs(null, `set local session_replication_role = replica; update ops.maintenance_attachments set created_at = now() - interval '25 hours' where id in ('a_p0', 'a_p1')`)
  assert.equal((await sqlAs("EMP", `select private.maintenance_expire_pending() n`))[0].n, 2, "two uploads expired")
  assert.deepEqual((await db.query(`select attachment_id, reason, requested_by from ops.maintenance_storage_purges order by attachment_id`)).rows,
    [{ attachment_id: "a_p0", reason: "Upload not completed within 24 hours", requested_by: null }, { attachment_id: "a_p1", reason: "Upload not completed within 24 hours", requested_by: null }], "expired uploads queued")
  assert.equal(await count(`select count(*) from audit.events where module = 'Maintenance' and actor_kind = 'SYSTEM' and record_id in ('a_p0', 'a_p1')`), 2, "…each with a SYSTEM event")
  await sqlAs("EMP", att("a_11", "mnt_1"))
  await assert.rejects(sqlAs("EMP", att("a_x", "no_such_invoice")), /saved maintenance invoice|foreign key/, "an attachment belongs to a saved bill")
  // Removing one attachment: Owner / Dev only, with a reason; it queues the file.
  assert.deepEqual(await sqlAs("EMP", `delete from ops.maintenance_attachments where id = 'a_1' returning id`), [], "Employee: no attachment removal")
  await assert.rejects(sqlAs("EMP1", `${ev("DELETED", "Maintenance attachment", "a_1", { reason: "Wrong bill" })}`), /row-level security|row level security/, "EMP 1: not even a DELETED event")
  assert.deepEqual(await sqlAs("EMP", storageRemove(["invoices/mnt_1/a_1.jpg"])), [], "Employee: no file removal through the Storage API")
  assert.deepEqual(await sqlAs("OWNER", storageRemove(["invoices/mnt_1/a_1.jpg"])), [], "nobody removes a live file, not even the Owner")
  await assert.rejects(sqlAs("OWNER", `delete from ops.maintenance_attachments where id = 'a_1'; ${ev("DELETED", "Maintenance attachment", "a_1")}`), /needs a reason of at least 3 characters/, "removing an attachment needs a reason")
  await sqlAs("OWNER", `delete from ops.maintenance_attachments where id = 'a_1'; ${ev("DELETED", "Maintenance attachment", "a_1", { reason: "Wrong bill" })}`)
  assert.deepEqual(await one(`select reason, requested_by from ops.maintenance_storage_purges where attachment_id = 'a_1'`), { reason: "Wrong bill", requested_by: P.OWNER }, "the file is queued with the reason")
  // Permanent deletion of an invoice: Owner / Dev; its items and attachments go; its live files are queued (expired ones were already).
  assert.deepEqual(await sqlAs("EMP", `delete from ops.maintenance_invoices where id = 'mnt_1' returning id`), [], "Employee: no permanent deletion")
  await assert.rejects(sqlAs("DEV", `delete from ops.maintenance_invoices where id = 'mnt_1'; ${ev("DELETED", "Maintenance invoice", "mnt_1")}`), /reason \(at least 3 characters\) is required on its DELETED event/, "permanent deletion needs a reason")
  assert.deepEqual(await sqlAs("EMP1", `delete from ops.maintenance_invoices where id = 'mnt_1' returning id`), [], "EMP 1: no permanent deletion")
  await sqlAs("DEV", `delete from ops.maintenance_invoices where id = 'mnt_1'; ${ev("DELETED", "Maintenance invoice", "mnt_1", { reason: "Entered twice" })}`)
  assert.equal(await count(`select count(*) from ops.maintenance_invoice_items where invoice_id = 'mnt_1'`) + await count(`select count(*) from ops.maintenance_attachments where invoice_id = 'mnt_1'`), 0, "its items and attachments are gone")
  assert.equal(await count(`select count(*) from ops.maintenance_storage_purges where invoice_id = 'mnt_1' and reason = 'Entered twice'`), 8, "8 live attachments queued with the deletion's reason (2 expired were queued before)")
  assert.equal(await count(`select count(*) from ops.maintenance_storage_purges where invoice_id = 'mnt_1' and completed_at is null`), 11, "11 files in the queue for the invoice")
  // Processing: Owner / Dev claim, remove through the Storage API, finish. A failure is retried with backoff.
  await assert.rejects(sqlAs("EMP", `select * from private.maintenance_purge_claim(10)`), /can't remove maintenance files/, "Employee can't process the queue")
  assert.equal((await sqlAs("EMP", `select count(*)::int n from ops.maintenance_storage_purges`))[0].n, 0, "…nor read it")
  const claimed = (await sqlAs("OWNER", `select * from private.maintenance_purge_claim(50)`)) as { id: number; storage_path: string }[]
  assert.equal(claimed.length, 11, "the Owner claims every due row")
  assert.equal((await sqlAs("DEV", `select * from private.maintenance_purge_claim(50)`)).length, 0, "a claimed row isn't claimed twice")
  const a1Row = claimed.find((c) => c.storage_path === "invoices/mnt_1/a_1.jpg")!
  assert.equal((await sqlAs("OWNER", `select private.maintenance_purge_finish(${a1Row.id}, null) r`))[0].r, "retry", "the file is still there → retry, not completed")
  const failed = await one(`select attempts, last_error, next_attempt_at > now() + interval '1 minute' later from ops.maintenance_storage_purges where id = ${a1Row.id}`)
  assert.deepEqual(failed, { attempts: 1, last_error: "The file is still in storage", later: true }, "attempt, error and backoff recorded")
  assert.deepEqual(await sqlAs("OWNER", storageRemove(["invoices/mnt_1/a_1.jpg"])), [{ name: "invoices/mnt_1/a_1.jpg" }], "the Owner removes a queued file through the Storage API")
  await assert.rejects(sqlAs(null, `delete from storage.objects where bucket_id = 'maintenance-bills'`), /Use the Storage API/, "SQL never deletes Storage rows (Supabase's protection)")
  assert.equal((await sqlAs("OWNER", `select private.maintenance_purge_retry(array[${a1Row.id}]::bigint[]) n`))[0].n, 1, "Retry now")
  const again = (await sqlAs("OWNER", `select * from private.maintenance_purge_claim(50)`)) as { id: number }[]
  assert.deepEqual(again.map((c) => c.id), [a1Row.id], "the retried row is due again")
  for (const c of claimed) assert.equal((await sqlAs("OWNER", `select private.maintenance_purge_finish(${c.id}, null) r`))[0].r, "completed", "files already gone (never uploaded) complete")
  assert.equal((await sqlAs("DEV", `select private.maintenance_purge_finish(${a1Row.id}, null) r`))[0].r, "completed", "finishing again is harmless")
  assert.equal(await count(`select count(*) from ops.maintenance_storage_purges where completed_at is null`), 0)
  await assert.rejects(sqlAs(null, `delete from ops.maintenance_storage_purges`), /never deleted from/, "the queue is never deleted from, not even from the SQL Editor")
  await assert.rejects(sqlAs(null, `update ops.maintenance_storage_purges set completed_at = null`), /never change/, "a completed row stays completed")
  // Orphans: a bucket file older than 24 h with no live attachment is queued once.
  await sqlAs(null, `insert into storage.objects (bucket_id, name, metadata, created_at) values ('maintenance-bills', 'invoices/gone/x1.pdf', '{"size": 1}', now() - interval '2 days')`)
  await assert.rejects(sqlAs("EMP", `select private.maintenance_enqueue_orphans()`), /can't remove maintenance files/)
  assert.equal((await sqlAs("DEV", `select private.maintenance_enqueue_orphans() n`))[0].n, 1, "the orphan is queued")
  assert.equal((await sqlAs("DEV", `select private.maintenance_enqueue_orphans() n`))[0].n, 0, "…once")

  /* ================================================================ T-10 audit enforcement and reasons */
  await assert.rejects(sqlAs("EMP", `${invoiceRow(mk("au_1", {}))} ${itemRows("au_1", mk("au_1", {}).items)}`), /has no audit event|reason \(at least 3/, "no invoice without its event")
  await assert.rejects(sqlAs("EMP", `insert into ops.maintenance_masters (id, kind, name) values ('itm_x', 'ITEM', 'Clutch plate')`), /has no audit event/, "no list entry without its event")
  await assert.rejects(sqlAs("EMP", att("a_noev", "co_5").replace(/insert into audit\.events[\s\S]*$/, "")), /has no audit event/, "no attachment without its event")
  await assert.rejects(sqlAs("EMP", `update ops.maintenance_invoice_items set price = 900 where id = 'co_5_li'; update ops.maintenance_invoices set base_amount = 900 where id = 'co_5'`), /has no audit event|reason \(at least 3/, "no item change without the invoice's event")
  await assert.rejects(sqlAs("EMP", `update ops.maintenance_invoice_items set price = 900 where id = 'co_5_li'; update ops.maintenance_invoices set base_amount = 900 where id = 'co_5'; ${ev("UPDATED", "Maintenance invoice", "co_5")}`), /reason \(at least 3 characters\)/, "a money edit needs a reason")
  await sqlAs("EMP", `update ops.maintenance_invoice_items set price = 900 where id = 'co_5_li'; update ops.maintenance_invoices set base_amount = 900 where id = 'co_5'; ${ev("UPDATED", "Maintenance invoice", "co_5", { reason: "Discount on the bill" })}`)
  await assert.rejects(sqlAs("EMP", `update ops.maintenance_invoices set service_km = 13000 where id = 'co_5'; ${ev("UPDATED", "Maintenance invoice", "co_5", { reason: "  " })}`), /reason/, "Service KM is a money / link field: reason required")
  // An item is removed by a non-Owner only inside the invoice's audited edit whose "before" lists it.
  await sqlAs("EMP", `insert into ops.maintenance_invoice_items (id, invoice_id, line_no, item_id, item_name, price) values ('co_5_li2', 'co_5', 1, 'itm_3', 'Brake pads', 100);
    update ops.maintenance_invoices set base_amount = 1000 where id = 'co_5'; ${ev("UPDATED", "Maintenance invoice", "co_5", { reason: "Missed item" })}`)
  await assert.rejects(sqlAs("EMP", `delete from ops.maintenance_invoice_items where id = 'co_5_li2'; update ops.maintenance_invoices set base_amount = 900 where id = 'co_5';
    ${ev("UPDATED", "Maintenance invoice", "co_5", { reason: "Remove item", before: { items: [] }, after: {} })}`), /Only the Owner and Dev can delete records/, "Employee: no item removal outside an audited edit that lists it")
  await sqlAs("EMP", `delete from ops.maintenance_invoice_items where id = 'co_5_li2'; update ops.maintenance_invoices set base_amount = 900 where id = 'co_5';
    ${ev("UPDATED", "Maintenance invoice", "co_5", { reason: "Remove item", before: { items: [{ id: "co_5_li" }, { id: "co_5_li2" }] }, after: { items: [{ id: "co_5_li" }] } })}`)
  assert.equal(await count(`select count(*) from ops.maintenance_invoice_items where invoice_id = 'co_5'`), 1, "…inside one it can")
  // Events are visible to Maintenance roles (module_resource), never to the AdBlue profiles.
  assert.ok((await sqlAs<{ n: number }>("EMP1", `select count(*)::int n from audit.events where module = 'Maintenance'`))[0].n > 0, "EMP 1 sees Maintenance history")
  assert.equal((await sqlAs("ADBLUE", `select count(*)::int n from audit.events where module = 'Maintenance'`))[0].n, 0, "Adblue sees none")

  /* ================================================================ discount (20261205000100, owner 5 Dec 2026): after GST */
  {
    // A bill of ₹9,999.99 at 18% (the Employee's), for the discount alone.
    await sqlAs("EMP", createInvoice(mk("disc_1", { items: [{ id: "disc_1_li", itemId: "itm_2", name: "Engine oil change", price: 9999.99 }] })))
    const upd = (set: string, reason?: string) => `update ops.maintenance_invoices set ${set} where id = 'disc_1'; ${ev("UPDATED", "Maintenance invoice", "disc_1", reason ? { reason } : {})}`
    const row = async () => {
      const r = await one(`select base_amount, cgst + sgst + igst tax, discount_type, discount_value, discount_amount, final_amount, total_amount from ops.maintenance_invoices where id = 'disc_1'`)
      assert.equal(Number(r.total_amount), Number(r.base_amount) + Number(r.tax), "total_amount stays base + GST (before the discount)")
      return [Number(r.base_amount), Number(r.tax), r.discount_type, Number(r.discount_value), Number(r.discount_amount), Number(r.final_amount)]
    }
    assert.deepEqual(await row(), [9999.99, 1800, null, 0, 0, 11799.99], "an invoice without a discount: final_amount = base + GST, as before")
    await assert.rejects(sqlAs("EMP", upd(`discount_type = 'PERCENT', discount_value = 10, discount_amount = 1000`)), /reason \(at least 3 characters\)/, "a discount change is a money edit: reason required")
    await sqlAs("EMP", upd(`discount_type = 'PERCENT', discount_value = 10, discount_amount = 1000`, "Workshop discount"))
    assert.deepEqual(await row(), [9999.99, 1800, "PERCENT", 10, 1000, 10799.99], "10% of ₹9,999.99 = ₹1,000.00 (round half away); GST unchanged; final_amount = base + GST − discount")
    await assert.rejects(sqlAs("EMP", upd(`discount_value = 10, discount_amount = 999.99`, "Wrong amount")), /maintenance_invoices_discount_ok/, "the stored ₹ must equal the % of the base")
    await assert.rejects(sqlAs("EMP", upd(`discount_value = 100.5, discount_amount = 10049.99`, "Too much")), /maintenance_invoices_discount_ok/, "a percentage at most 100%")
    await assert.rejects(sqlAs("EMP", upd(`discount_type = 'AMOUNT', discount_value = 11800, discount_amount = 11800`, "Too much")), /maintenance_invoices_discount_ok/, "never more than base + GST (₹11,799.99)")
    await assert.rejects(sqlAs("EMP", upd(`discount_type = 'AMOUNT', discount_value = 10.005, discount_amount = 10.005`, "Paise")), /check constraint/, "2 decimals at most — refused, never rounded")
    await assert.rejects(sqlAs("EMP", upd(`discount_type = null, discount_value = 0, discount_amount = 50`, "Orphan amount")), /maintenance_invoices_discount_ok/, "no ₹ off without a discount type")
    await sqlAs("EMP", upd(`discount_type = 'AMOUNT', discount_value = 11799.99, discount_amount = 11799.99`, "Fully waived"))
    assert.equal((await row())[5], 0, "the whole total may be discounted: ₹0")
    await sqlAs("EMP", upd(`discount_type = null, discount_value = 0, discount_amount = 0`, "No discount after all"))
    assert.deepEqual(await row(), [9999.99, 1800, null, 0, 0, 11799.99], "removed: back to base + GST")
  }

  /* ================================================================ T-11 the duplicate-invoice warning lookup */
  await sqlAs("EMP", createInvoice(mk("dup_1", { no: "inv-001 ", vehicle: "veh_3", customer: null })))
  await sqlAs("EMP", createInvoice(mk("dup_2", { no: "INV-001", vehicle: "veh_3", customer: null })))
  assert.deepEqual((await sqlAs("EMP", `select id from ops.maintenance_invoices where supplier_id = 'sup_2' and invoice_no_key = upper(btrim(regexp_replace('Inv-001', '\\s+', ' ', 'g'))) order by id`)).map((r) => r.id), ["dup_1", "dup_2"],
    "same supplier + same number (case / spaces ignored) is found — saved anyway: a warning, never a block")
  assert.equal(await count(`select count(*) from pg_index where indexrelid = 'ops.maintenance_invoices_duplicate_idx'::regclass and not indisunique`), 1, "the lookup's index (not unique)")

  /* ================================================================ T-12 resets and rollback */
  {
    // 05 Part A: Maintenance cleared with the business data; each live file queued; the queue and Storage kept.
    await sqlAs("EMP", att("a_r1", "co_5"))
    await sqlAs("EMP", upload("co_5", "a_r1"))
    await sqlAs("EMP", confirm("a_r1"))
    await sqlAs("EMP", att("a_r2", "co_5", { ext: "pdf" }))
    // 02 backup: the attachment rows, and the bill files in its Storage list (the files themselves are downloaded apart).
    const backup = ((await db.exec(read(SCRIPTS, "02-backup-business-data.sql"))).at(-1)!.rows[0] as { backup: { row_counts: Record<string, number>; storage: { contents_included: boolean; objects: { bucket: string; path: string }[] } } }).backup
    assert.equal(backup.row_counts["ops.maintenance_attachments"], await count(`select count(*) from ops.maintenance_attachments`), "02 backs up the attachment rows")
    assert.equal(backup.storage.contents_included, false, "02 never claims the file contents")
    assert.ok(backup.storage.objects.some((o) => o.bucket === "maintenance-bills" && o.path === "invoices/co_5/a_r1.jpg"), "02 lists the stored bill files")
    const queueBefore = await count(`select count(*) from ops.maintenance_storage_purges`)
    // 03 (the go-live reset) on a copy of this database: the same outcome.
    const copy = new PGlite({ loadDataDir: await db.dumpDataDir(), extensions: { btree_gist } })
    await copy.exec(`select set_config('vt.confirm_reset', 'dqnoducqiootfvkzskhu', false); ${reset03}`)
    const c = async (t: string) => Number(((await copy.query(`select count(*)::int n from ${t}`)).rows[0] as { n: number }).n)
    for (const t of ["maintenance_masters", "maintenance_invoices", "maintenance_invoice_items", "maintenance_attachments"]) assert.equal(await c(`ops.${t}`), 0, `03: ops.${t} cleared`)
    assert.equal(await c("ops.maintenance_storage_purges"), queueBefore + 2, "03: the two live files queued, the queue kept")
    assert.equal(await c("storage.objects where name = 'invoices/co_5/a_r1.jpg'"), 1, "03: Storage untouched")
    await copy.close()
    await db.exec(partA)
    for (const t of ["maintenance_masters", "maintenance_invoices", "maintenance_invoice_items", "maintenance_attachments"]) assert.equal(await count(`select count(*) from ops.${t}`), 0, `05: ops.${t} cleared`)
    assert.equal(await count(`select count(*) from ops.maintenance_storage_purges`), queueBefore + 2, "05: the two live files queued, the queue kept")
    assert.equal(await count(`select count(*) from storage.objects where name = 'invoices/co_5/a_r1.jpg'`), 1, "05: Storage untouched (the app's cleanup removes the file)")
    assert.deepEqual(stops(await runScript(RO, "36-maintenance-post-apply.sql")).map((x) => x.split(" ")[0]), ["3", "7", "18"], "36 after a reset: as after M4 (the permission rows kept)")
    assert.deepEqual(stops(await runScript(RO, "40-maintenance-adblue-post-apply.sql")), [], "40 still OK after a reset")
  }
  await db.close()
  {
    // Rollback 14: refused with data; on an unused install it restores exactly the state before M1 (bar the empty
    // bucket row, which only the Storage API may delete), and the migrations apply again.
    const rdb = await build(beforeMaintenance)
    const pre = await dbState(rdb)
    await rdb.exec(read(MIG, M1))
    await rdb.exec(read(MIG, M2))
    const rollback = read(SCRIPTS, "14-rollback-maintenance.sql")
    await rdb.exec(`begin; insert into ops.maintenance_masters (id, kind, name) values ('s', 'SUPPLIER', 'S'); ${sysEv("CREATED", "Maintenance", "Maintenance supplier", "s")} commit;`)
    await assert.rejects(rdb.exec(rollback), /Maintenance holds data/, "14 refuses while Maintenance holds data")
    await rdb.exec("rollback")
    await rdb.close()
    const cdb = await build(beforeMaintenance)
    await cdb.exec(read(MIG, M1))
    await cdb.exec(read(MIG, M2))
    // Rollback 15 (the discount): on an install without discounts, the exact state before M3.
    const beforeDiscount = await dbState(cdb)
    await cdb.exec(read(MIG, M3))
    await cdb.exec(read(SCRIPTS, "15-rollback-maintenance-discount.sql"))
    assert.equal(await dbState(cdb), beforeDiscount, "15: tables, columns, constraints and functions exactly as before the discount migration")
    await cdb.exec(read(MIG, M3))
    // The AdBlue profiles' Maintenance access (M4, owner 6 Dec 2026): additive; its rollback 16 restores the exact state.
    const beforeAdblue = await dbState(cdb)
    await cdb.exec(read(MIG, M4))
    await assert.rejects(cdb.exec(read(MIG, M4)), /already applied/, `${M4}: a second run stops`)
    await cdb.exec("rollback")
    // Adblue adds list entries (M5): its rollback 17 restores the exact state after M4.
    const beforeListAdd = await dbState(cdb)
    await assert.rejects(cdb.exec(read(SCRIPTS, "17-rollback-maintenance-adblue-list-add.sql")), /not applied/, "17 before M5: stops")
    await cdb.exec("rollback")
    await cdb.exec(read(MIG, M5))
    await cdb.exec(read(SCRIPTS, "17-rollback-maintenance-adblue-list-add.sql"))
    assert.equal(await dbState(cdb), beforeListAdd, "17: list rules exactly as after M4")
    await cdb.exec(read(MIG, M5))
    await assert.rejects(cdb.exec(read(SCRIPTS, "16-rollback-maintenance-adblue-profiles.sql")), /policy .* does not exist/, "16 refuses while M5 is applied (run 17 first)")
    await cdb.exec("rollback")
    await cdb.exec(read(SCRIPTS, "17-rollback-maintenance-adblue-list-add.sql"))
    await cdb.exec(read(SCRIPTS, "16-rollback-maintenance-adblue-profiles.sql"))
    assert.equal(await dbState(cdb), beforeAdblue, "16: permission rows, policies and functions exactly as before M4")
    await cdb.exec(read(SCRIPTS, "15-rollback-maintenance-discount.sql"))
    await cdb.exec(rollback)
    assert.equal(await dbState(cdb), pre, "14: functions (module_resource's exact text), policies, tables, constraints, indexes, triggers and permissions as before M1")
    const preflight = async () => (await cdb.exec(read(RO, "35-maintenance-preflight.sql"))).at(-1)!.rows as Check[]
    assert.deepEqual(stops(await preflight()).map((s) => s.split(" ")[0]), ["15"], "35: only the empty bucket remains…")
    await cdb.exec(`begin; select set_config('storage.allow_delete_query', 'true', true); delete from storage.buckets where id = 'maintenance-bills'; commit;`) // Dashboard / Storage API
    assert.deepEqual(stops(await preflight()), [], "…once it is deleted, every CHECK OK again")
    // Both resets still run on a database without Maintenance (its tables are skipped, not required).
    await cdb.exec(partA)
    await cdb.exec(`select set_config('vt.confirm_reset', 'dqnoducqiootfvkzskhu', false); ${reset03}`)
    await cdb.exec(read(MIG, M1))
    await cdb.exec(read(MIG, M2))
    assert.deepEqual(stops((await cdb.exec(read(RO, "36-maintenance-post-apply.sql"))).at(-1)!.rows as Check[]), [], "re-applied after the rollback: 36 OK")
    await cdb.close()
  }
  console.log("maintenance db: migrations (prerequisites, idempotence, module_resource kept), roles, invoices / items, tax = calculateTax, company from assignments, month locks, deletion (no archive), attachments and Storage rules, file-cleanup queue, audit and reasons, discount after GST (20261205000100), duplicate lookup, reset and rollback: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
