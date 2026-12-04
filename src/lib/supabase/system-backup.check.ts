/**
 * Complete database backup and restore (owner, 3 Dec 2026):  npm run check:system-backup
 * On disposable PGlite databases built from every migration (stand-in auth and Storage) — never a real project:
 *   1. discovery, no list: every table any migration creates is found and exported; the platform-schema list is the
 *      same in the code, 02 and the count function;
 *   2. the SQL script (02): every table, every column, every row — accounts, customer access, audit trail with deletion
 *      snapshots, archived records, ended assignments, settings — counts = the database's, valid JSON, a Storage list
 *      without contents, absent tables reported (never null), no secrets;
 *   3. it fails explicitly when row level security would hide rows, or a table can't be read;
 *   4. Settings → Data → Complete database backup: Dev only (every other role refused on the server), paged (small pages
 *      here), identical to the SQL script's backup, fails when RLS hides rows, when its verification function is missing,
 *      or when data changes during the export; a large audit trail stays valid JSON;
 *   5. restore into a fresh database: every table's rows, ids, relationships and values exactly (counts, checksums,
 *      foreign keys, a 30-digit number); refused for a bad confirmation, a cut-off or altered file, another schema, or
 *      missing Auth users; a dry run keeps nothing; the tool refuses a non-local database.
 *   6. future-proof: a brand-new schema (enum, unusual types and extreme values, identity and generated columns, a table
 *      without a primary key with duplicate rows, an empty table, a partitioned table) and a new column on an existing
 *      table — created with plain DDL, the backup code untouched — are exported by both paths identically and restored
 *      exactly; a platform schema and an extension-owned table are skipped and named; a new table Dev can't read stops
 *      the Settings export by name; targets missing a table / column, or with another type or an extra one, are refused.
 *   7. Export Complete Database (CSV) (owner, 4 Dec 2026), in sections 4 and 6: one CSV per discovered table in a ZIP with
 *      a manifest — Dev only; every table, header = the database's columns, row count = the database's, every value =
 *      PostgreSQL's own (checked cell by cell with an independent CSV reader and node's CRC-32), NULL vs empty text,
 *      special characters, big / NaN / infinite numbers, dates, arrays, JSON, archived and historical rows, 20,000+ rows.
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { PGlite } from "@electric-sql/pglite"
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist"
import { createHash } from "node:crypto"
import postgres from "postgres"
import { crc32 } from "node:zlib"
import { assembleSystemBackup, tableChecksum } from "@/lib/backup/assemble-system-backup"
import { assembleCsvExport, type CsvExport } from "@/lib/backup/csv-export"
import { md5Hex } from "@/lib/backup/md5"
import { assertLocalDatabase, assertLocalServer, checkRestore, isDryRunRollback, restoreSystemBackup, RESTORE_CONFIRMATION } from "@/lib/server/backup/restore-system-backup"
import { BACKUP_FORMAT_VERSION, discoverTables, handleSystemBackup, keyExpr, PLATFORM_SCHEMAS, qualified, settingsManifest, tableSummary, type BackupManifest } from "@/lib/server/backup/system-backup"
import type { Sql } from "@/lib/server/erp/tables"
import type { RequestIdentity } from "@/lib/request-scope"
import { STORAGE_STANDIN } from "./storage-standin"

const MIG = new URL("../../../supabase/migrations/", import.meta.url)
const SCRIPTS = new URL("../../../supabase/scripts/", import.meta.url)
const BACKUP_SQL = readFileSync(new URL("02-backup-business-data.sql", SCRIPTS), "utf8")

const U = { DEV: "00000000-0000-0000-0000-0000000000b1", OWNER: "00000000-0000-0000-0000-0000000000b2", EMP: "00000000-0000-0000-0000-0000000000b3", EMP1: "00000000-0000-0000-0000-0000000000b4", TATA: "00000000-0000-0000-0000-0000000000b5", ADBLUE: "00000000-0000-0000-0000-0000000000b6" }
const P = { DEV: "10000000-0000-0000-0000-0000000000b1", OWNER: "10000000-0000-0000-0000-0000000000b2", EMP: "10000000-0000-0000-0000-0000000000b3", EMP1: "10000000-0000-0000-0000-0000000000b4", TATA: "10000000-0000-0000-0000-0000000000b5", ADBLUE: "10000000-0000-0000-0000-0000000000b6", INVITED: "10000000-0000-0000-0000-0000000000b7" }
const ROLE = { DEV: "DEV", OWNER: "OWNER", EMP: "EMPLOYEE", EMP1: "EMP1", TATA: "TATA_ADBLUE", ADBLUE: "ADBLUE" } as const
type Who = keyof typeof ROLE
const who = (k: Who): RequestIdentity => ({ userId: U[k], profileId: P[k], role: ROLE[k], email: `${k.toLowerCase()}@example.com`, name: k })
const BIG = "12345678901234567890.123456789012" // no JavaScript number holds this

async function build(filter: (f: string) => boolean = () => true) {
  // PGlite decides Node vs browser from `window`, which the demo data's stand-in browser defines: hide it while building.
  const g = globalThis as { window?: unknown }
  const win = g.window
  delete g.window
  try {
    return await buildDb(filter)
  } finally {
    if (win !== undefined) g.window = win
  }
}
async function buildDb(filter: (f: string) => boolean) {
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
  await db.exec(STORAGE_STANDIN)
  for (const f of readdirSync(MIG).filter((f) => f.endsWith(".sql") && filter(f)).sort()) await db.exec(readFileSync(new URL(f, MIG), "utf8"))
  await db.exec(`insert into auth.users values ${Object.keys(U).map((k) => `('${U[k as Who]}', '${k.toLowerCase()}@example.com')`).join(", ")}`)
  await db.exec(`set timezone = 'UTC'`) // as every backup / restore path sets it (timestamps are part of each checksum)
  return db
}
const sqlOf = (db: PGlite): Sql => (async (text: string, params?: unknown[]) => (await db.query(text, params ?? [])).rows) as Sql
/** One transaction, as `transact` in the server engine (PGlite here). */
const transactOf = (db: PGlite) => (<T,>(fn: (sql: Sql) => Promise<T>) => db.transaction(async (tx) => fn((async (text: string, params?: unknown[]) => (await tx.query(text, params ?? [])).rows) as Sql))) as never
const beginAs = async (sql: Sql, id: RequestIdentity) => {
  await sql(`select set_config('role', 'authenticated', true), set_config('request.jwt.claim.sub', $1, true), set_config('timezone', 'UTC', true)`, [id.userId])
}
const count = async (db: PGlite, table: string) => Number(((await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]).n)

/** Reads the CSV export's ZIP (STORED entries) independently of the writer: every entry's CRC-32 by node's zlib. */
function unzipStored(chunks: Uint8Array[]) {
  const buf = Buffer.concat(chunks)
  const end = buf.length - 22
  assert.equal(buf.readUInt32LE(end), 0x06054b50, "ZIP: end record")
  const files = new Map<string, Buffer>()
  let p = buf.readUInt32LE(end + 16)
  for (let k = 0; k < buf.readUInt16LE(end + 10); k++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, "ZIP: central directory entry")
    const [crc, size, nameLen, at] = [buf.readUInt32LE(p + 16), buf.readUInt32LE(p + 24), buf.readUInt16LE(p + 28), buf.readUInt32LE(p + 42)]
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8")
    assert.equal(buf.readUInt32LE(at), 0x04034b50, `ZIP: ${name} local header`)
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
    const data = buf.subarray(start, start + size)
    assert.equal(crc32(data), crc, `ZIP: ${name} CRC-32`)
    files.set(name, data)
    p += 46 + nameLen
  }
  return files
}

/** An RFC 4180 reader that keeps NULL (empty, unquoted) apart from empty text (""): every record must end with "\n". */
function parseCsv(text: string) {
  assert.ok(text.startsWith("\uFEFF"), "CSV: UTF-8 byte-order mark")
  const rows: (string | null)[][] = []
  let i = 1
  while (i < text.length) {
    const row: (string | null)[] = []
    for (;;) {
      if (text[i] === '"') {
        let v = ""
        i++
        for (;;) {
          const q = text.indexOf('"', i)
          assert.ok(q >= 0, "CSV: quoted field closed")
          v += text.slice(i, q)
          i = q + 1
          if (text[i] !== '"') break
          v += '"'
          i++
        }
        row.push(v)
      } else {
        let j = i
        while (j < text.length && text[j] !== "," && text[j] !== "\n") j++
        row.push(j === i ? null : text.slice(i, j))
        i = j
      }
      if (text[i] === ",") {
        i++
        continue
      }
      assert.equal(text[i], "\n", "CSV: every record ends with a line feed")
      i++
      break
    }
    rows.push(row)
  }
  return rows
}

/**
 * The CSV export against the database itself: every discovered table has its file and manifest row; headers = the
 * table's columns; rows = count(*); and every cell = PostgreSQL's own text of that value (strings unescaped, numbers /
 * booleans / arrays / JSON as printed, NULL as NULL), row by row in backup order.
 */
async function verifyCsvExport(db: PGlite, exp: CsvExport, what: string) {
  const tables = await discoverTables(sqlOf(db))
  const files = unzipStored(exp.zip)
  const text = (name: string) => files.get(name)!.toString("utf8")
  const listed = parseCsv(text("_manifest.csv"))
  assert.deepEqual(listed[0], ["Schema", "Table", "File", "Rows", "Columns", "Primary key", "Status"], `${what}: manifest header`)
  assert.deepEqual(listed.slice(1).map((r) => `${r[0]}.${r[1]}`), tables.map((t) => t.name), `${what}: every discovered table in the manifest, none extra`)
  assert.deepEqual([...files.keys()].sort(), ["_README.txt", "_manifest.csv", "_columns.csv", "_manifest.json", ...listed.slice(1).map((r) => r[2]!)].sort(), `${what}: one CSV per table, plus the manifest files`)
  const json = JSON.parse(text("_manifest.json")) as BackupManifest & { csv: { files: Record<string, string> } }
  assert.deepEqual(parseCsv(text("_columns.csv")).slice(1).map((c) => `${c[0]}.${c[1]}.${c[3]}:${c[4]}`), tables.flatMap((t) => t.columns.map((c) => `${t.name}.${c.name}:${c.type}`)), `${what}: _columns.csv = every column and its type`)
  let cells = 0
  for (const [k, t] of tables.entries()) {
    const m = listed[k + 1]
    assert.equal(json.csv.files[t.name], m[2], `${t.name}: same file in both manifests`)
    const csv = parseCsv(text(m[2]!))
    assert.deepEqual(csv[0], t.columns.map((c) => c.name), `${t.name}: headers = the database's columns`)
    const n = await count(db, qualified(t.name))
    assert.equal(csv.length - 1, n, `${t.name}: CSV rows = database rows`)
    assert.equal(m[3], String(n), `${t.name}: manifest row count`)
    assert.equal(json.row_counts[t.name], n, `${t.name}: _manifest.json row count`)
    const expected = (
      await db.query<{ cells: string }>(
        `select (select json_agg(case jsonb_typeof(r.j -> c.name) when 'null' then null when 'string' then r.j ->> c.name else (r.j -> c.name)::text end order by c.ord)
                 from jsonb_array_elements_text($1::jsonb) with ordinality c(name, ord))::text as cells
         from (select to_jsonb(x) as j, ${keyExpr(t)} as k from ${qualified(t.name)} x) r order by r.k`,
        [JSON.stringify(t.columns.map((c) => c.name))]
      )
    ).rows.map((r) => JSON.parse(r.cells) as (string | null)[])
    assert.deepEqual(csv.slice(1), expected, `${t.name}: every value = the database's`)
    cells += n * t.columns.length
  }
  assert.equal(exp.tables, tables.length, `${what}: table count reported`)
  return { files, cells }
}

/** Realistic, relationship-valid data: the app's demo dataset written through the shared database's own mapping, plus accounts, grants, audit history, archived and ended records, odd text, a huge number and a Storage file. */
async function seed(db: PGlite) {
  const sql = sqlOf(db)
  await db.exec(`set session_replication_role = replica; set timezone = 'UTC';`) // triggers off while seeding (audit presence etc.)
  await import("@/lib/api/test-browser")
  const { readCollection, readSettings } = await import("@/lib/storage/local-store")
  const { applyUpserts, loadSettings, SPECS, WRITE_ORDER, writeSettings } = await import("@/lib/server/erp/tables")
  const ctx = { extras: new Map(), identity: who("DEV") }
  await writeSettings(sql, await loadSettings(sql), readSettings()!)
  await db.exec(`delete from ops.tyre_masters`) // the migration's starting repair types: the demo data brings its own (same names)
  for (const key of WRITE_ORDER) {
    const spec = SPECS[key] as unknown as { table: string | null; load: (s: Sql, c: typeof ctx) => Promise<{ id: string }[]> }
    if (!spec.table) continue
    const before = await spec.load(sql, ctx)
    const mine = (readCollection(key) as unknown as { id: string }[]).filter((r) => !before.some((b) => b.id === r.id))
    await applyUpserts(sql, key, before as never, mine as never, ctx as never)
  }
  const cust = (await db.query<{ id: string }>(`select id from core.customers order by id limit 2`)).rows
  const veh = (await db.query<{ id: string }>(`select id from core.vehicles order by id limit 1`)).rows[0].id
  await db.exec(`
    insert into public.profiles (id, user_id, email, full_name, role, status, activated_at) values
      ${(Object.keys(ROLE) as Who[]).map((k) => `('${P[k]}', '${U[k]}', '${k.toLowerCase()}@example.com', 'Person ${k}', '${ROLE[k]}', 'ACTIVE', now())`).join(", ")},
      ('${P.INVITED}', null, 'invited@example.com', null, 'EMPLOYEE', 'INVITED', null);
    insert into core.profile_customer_access (profile_id, customer_id, granted_by) values ('${P.TATA}', '${cust[0].id}', '${P.DEV}');
    insert into audit.events (id, actor_kind, actor_user_id, actor_role, action, module, record_type, record_id, label, before, reason) values
      ('aud_del1', 'SESSION', '${P.DEV}', 'DEV', 'DELETED', 'Diesel', 'Diesel entry', 'dsl_gone', 'A deleted fill', '{"litres": 110.125, "note": "line1\\nline2 \\"quoted\\" — नमस्ते"}', 'Entered twice'),
      ('aud_prec', 'SYSTEM', null, null, 'UPDATED', 'System', 'Data', 'precision', 'Precision', '{"n": ${BIG}}', null);
    insert into audit.reviews (event_id, actor_user_id, actor_role) values ('aud_del1', '${P.OWNER}', 'OWNER');
    update core.customers set status = 'ARCHIVED', name = E'Archived "Quote" \\\\ back\\\\slash\\nNew line — नमस्ते' where id = '${cust[1].id}';
    insert into core.vehicle_assignments (vehicle_id, customer_id, start_date, end_date, status) values ('${veh}', '${cust[0].id}', '2019-01-01', '2019-12-31', 'ENDED');
    insert into ops.maintenance_masters (id, kind, name) values ('mms_bk', 'SUPPLIER', 'Backup Workshop');
    insert into core.month_locks (id, month, state, changed_by_role, changed_by) values ('mlk_bk', '2026-09', 'LOCKED', 'OWNER', '${P.OWNER}');
    insert into storage.buckets (id, name, public) values ('docs-test', 'docs-test', false);
    insert into storage.objects (bucket_id, name, metadata) values ('docs-test', 'folder/bill one.pdf', '{"size": 2048, "mimetype": "application/pdf"}');
    set session_replication_role = origin;`)
}

async function main() {
  /* ================================================================ 1. coverage against the repository */
  const fromMigrations = new Set<string>()
  for (const f of readdirSync(MIG).filter((f) => f.endsWith(".sql")))
    for (const m of readFileSync(new URL(f, MIG), "utf8").matchAll(/^\s*create table (?:if not exists )?([a-z_]+\.[a-z_]+)/gim)) fromMigrations.add(m[1].toLowerCase())
  // The platform-schema list is the same in the three places that discover tables (the code, 02, the count function).
  const MIGRATION_SQL = readFileSync(new URL("20261203000000_backup_verification.sql", MIG), "utf8")
  const listIn = (text: string, re: RegExp) => [...(text.match(re)?.[1].matchAll(/'([a-z_]+)'/g) ?? [])].map((m) => m[1])
  assert.deepEqual(listIn(BACKUP_SQL, /platform constant text\[\] := array\[([^\]]*)\]/), [...PLATFORM_SCHEMAS], "02's platform list = the code's")
  assert.deepEqual(listIn(MIGRATION_SQL, /n\.nspname <> all \(array\[([^\]]*)\]\)/), [...PLATFORM_SCHEMAS], "the count function's platform list = the code's")
  assert.equal(readFileSync(new URL("../backup/assemble-system-backup.ts", import.meta.url), "utf8").match(/const FORMAT_VERSION = (\d+)/)?.[1], String(BACKUP_FORMAT_VERSION), "the browser reads the server's format version")

  const db = await build()
  await seed(db)
  const sql = sqlOf(db)
  const catalog = (await discoverTables(sql)).map((t) => t.name)
  // Discovered, not listed: every table any migration creates is found — no list to maintain.
  assert.deepEqual(catalog, [...fromMigrations].sort(), "the database's application tables = every table the migrations create")

  /* ================================================================ 2. the SQL script */
  const raw = await db.exec(BACKUP_SQL)
  const sqlBackup = (raw.at(-1)!.rows[0] as { backup: BackupManifest & { tables: Record<string, unknown[]> } }).backup
  const sqlText = (await db.query<{ t: string }>(`select pg_temp.vt_system_backup()::text as t`)).rows[0].t // the exact text the SQL Editor shows
  // H1: the function is STABLE — every query in it reads the calling statement's snapshot (one instant for all tables).
  assert.equal((await db.query<{ v: string }>(`select provolatile as v from pg_proc where proname = 'vt_system_backup' and pronamespace = pg_my_temp_schema()`)).rows[0].v, "s", "02's function is STABLE (one snapshot)")
  assert.equal(sqlBackup.format, "vishal-erp-system-backup")
  assert.equal(sqlBackup.format_version, 2)
  assert.match(sqlBackup.schema_version, /^md5:[0-9a-f]{32}$/)
  assert.ok(!Number.isNaN(Date.parse(sqlBackup.exported_at)), "export time")
  assert.deepEqual(sqlBackup.coverage.map((c) => `${c.table}:${c.status}`), catalog.map((t) => `${t}:exported`), "coverage: every table, exported")
  for (const t of await discoverTables(sql)) {
    const n = await count(db, t.name)
    assert.equal(sqlBackup.row_counts[t.name], n, `${t.name}: every row counted`)
    assert.equal(sqlBackup.tables[t.name].length, n, `${t.name}: every row exported`)
    assert.deepEqual(sqlBackup.coverage.find((c) => c.table === t.name)!.columns, t.columns, `${t.name}: every column listed with its definition`)
    const cols = t.columns.map((c) => c.name).sort()
    for (const row of sqlBackup.tables[t.name] as Record<string, unknown>[]) assert.deepEqual(Object.keys(row).sort(), cols, `${t.name}: every column in each row`)
    assert.equal(sqlBackup.checksums[t.name], (await tableSummary(sql, t)).checksum, `${t.name}: checksum`)
  }
  for (const t of ["public.profiles", "core.profile_customer_access", "audit.events", "audit.reviews", "core.role_permissions", "core.companies", "core.app_settings", "core.vehicle_types", "finance.payment_categories", "ops.maintenance_masters", "core.month_locks"])
    assert.ok((sqlBackup.tables[t] ?? []).length > 0, `${t}: included with its rows`)
  assert.equal(sqlBackup.tables["public.profiles"].length, 7, "every account, the invited one too")
  const tablesOf = (b: { tables: Record<string, unknown[]> }, t: string) => b.tables[t] as Record<string, unknown>[]
  assert.ok(tablesOf(sqlBackup, "core.customers").some((c) => c.status === "ARCHIVED" && String(c.name).includes('"Quote" \\ back\\slash\nNew line — नमस्ते')), "archived records and special characters exactly")
  assert.ok(tablesOf(sqlBackup, "core.vehicle_assignments").some((a) => a.status === "ENDED" && a.end_date === "2019-12-31"), "ended assignments")
  assert.ok(tablesOf(sqlBackup, "audit.events").some((e) => e.action === "DELETED" && (e.before as { litres: number }).litres === 110.125), "deletion snapshots")
  assert.ok(sqlText.includes(BIG), "a 30-digit number exactly (the JSON text)")
  assert.ok(tablesOf(sqlBackup, "public.profiles").every((p) => typeof p.id === "string" && /^[0-9a-f-]{36}$/.test(p.id as string)), "UUIDs")
  assert.ok(tablesOf(sqlBackup, "public.profiles").some((p) => p.user_id === null), "NULLs")
  const storage = sqlBackup.storage as { contents_included: boolean; buckets: { id: string }[]; objects: { bucket: string; path: string; file_name: string; size: number; mimetype: string }[] }
  assert.equal(storage.contents_included, false, "Storage: never claims the file contents")
  assert.deepEqual(storage.buckets.map((b) => b.id), ["docs-test", "maintenance-bills"], "every bucket listed (not only Maintenance's)")
  assert.deepEqual(storage.objects.map((o) => [o.bucket, o.path, o.file_name, o.size, o.mimetype]), [["docs-test", "folder/bill one.pdf", "bill one.pdf", 2048, "application/pdf"]], "Storage list: bucket, path, file name, size, type")
  // No secrets: nothing from Supabase Auth, no credential-like column.
  assert.ok(Object.keys(sqlBackup.tables).every((t) => !/^(auth|storage|vault|realtime|supabase_migrations)\./.test(t)), "no Supabase-internal table")
  const columns = sqlBackup.coverage.flatMap((c) => c.columns.map((x) => x.name))
  assert.deepEqual(sqlBackup.skipped_schemas.map((x) => x.schema), ["auth", "storage"], "platform schemas skipped — and named")
  assert.deepEqual(columns.filter((c) => /pass(word)?|secret|token|api_?key|refresh|encrypted|hash/i.test(c)), [], "no credential-like column")
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\.|sb_secret_|service_role/.test(sqlText), "no token or key text")
  JSON.parse(sqlText) // valid JSON

  /* ================================================================ 3. explicit failures */
  {
    // A database without some migrations: the backup holds exactly the tables that database has (no list to go stale).
    const old = await build((f) => f < "20261202000100")
    const b = ((await old.exec(BACKUP_SQL)).at(-1)!.rows[0] as { backup: BackupManifest & { tables: Record<string, unknown> } }).backup
    assert.deepEqual(b.coverage.map((c) => c.table), (await discoverTables(sqlOf(old))).map((t) => t.name), "exactly the tables on that database")
    assert.ok(!b.coverage.some((c) => c.table.startsWith("ops.maintenance")), "…no Maintenance tables where their migration isn't applied")
    assert.ok(Object.values(b.tables).every((v) => Array.isArray(v)), "no null in tables")
    // RLS: a role that can't see every row is refused before anything is read.
    await old.exec(`create role nobypass; grant usage on schema audit, billing, core, expense, finance, fuel, ops, public to nobypass;`)
    await old.exec(`drop function pg_temp.vt_system_backup(); set role nobypass`) // (a session's temp function belongs to its creator)
    await assert.rejects(old.exec(BACKUP_SQL), /row level security would hide rows from role nobypass/, "RLS would hide rows: refused")
    await old.exec(`reset role`)
    // A table that can't be read stops the backup (BYPASSRLS, but no SELECT on audit.reviews).
    await old.exec(`create role noread bypassrls; grant usage on schema audit, billing, core, expense, finance, fuel, ops, public, storage to noread;
      ${["audit", "billing", "core", "expense", "finance", "fuel", "ops", "public"].map((s) => `grant select on all tables in schema ${s} to noread;`).join(" ")}
      revoke select on audit.reviews from noread;`)
    await old.exec(`drop function if exists pg_temp.vt_system_backup(); set role noread`)
    await assert.rejects(old.exec(BACKUP_SQL), /audit\.reviews can't be read by role noread/, "an unreadable table: refused, named")
    await old.exec(`reset role`)
    await old.close()
  }

  /* ================================================================ 4. Settings → Data → Complete database backup */
  // H2: the browser's MD5 = node:crypto's = PostgreSQL's md5(text) (UTF-8), and a table's checksum = the manifest's algorithm.
  for (const sample of ["", "a", "नमस्ते — \"quoted\" \\ \n", "x".repeat(100_003), JSON.stringify({ big: BIG, s: "€😀" })]) {
    assert.equal(md5Hex(sample), createHash("md5").update(sample, "utf8").digest("hex"), "md5 = node:crypto")
    assert.equal(md5Hex(sample), (await db.query<{ m: string }>(`select md5($1::text) as m`, [sample])).rows[0].m, "md5 = PostgreSQL")
  }
  for (const name of ["core.customers", "audit.events", "public.profiles"]) {
    const t = (await discoverTables(sql)).find((x) => x.name === name)!
    const rows = (await db.query<{ r: string }>(`select to_jsonb(x)::text as r from ${name.split(".").map((p) => `"${p}"`).join(".")} x order by jsonb_build_array(${t.primaryKey.map((c) => `x."${c}"`).join(", ")})::text collate "C"`)).rows.map((r) => r.r)
    assert.equal(tableChecksum(rows), (await tableSummary(sql, t)).checksum, `${name}: the browser's checksum = the manifest's`)
  }
  // M1: the manifest's checks need one snapshot; outside REPEATABLE READ they are inconclusive (never a false "hidden rows").
  const readCommitted = <T,>(fn: (s: Sql) => Promise<T>) => db.transaction(async (tx) => fn((async (text: string, params?: unknown[]) => (await tx.query(text, params ?? [])).rows) as Sql))
  await assert.rejects(readCommitted(async (s) => { await beginAs(s, who("DEV")); return settingsManifest(s) }), /inconclusive: they must run in one snapshot \(REPEATABLE READ\), not "read committed"/, "M1: no verdict outside one snapshot")
  const transact = transactOf(db)
  let pages = 0
  const fetchAs = (id: RequestIdentity, limits = { rows: 7, bytes: 4000 }) => async (params: Record<string, string>) => {
    if (params.part === "page") pages++
    const { status, body } = await handleSystemBackup(transact, id, new URLSearchParams(params), beginAs, limits)
    const parsed = JSON.parse(body) as { error?: { message: string } }
    if (status !== 200) throw new Error(parsed.error?.message ?? String(status))
    return parsed
  }
  for (const k of ["OWNER", "EMP", "EMP1", "TATA", "ADBLUE"] as const) {
    for (const part of ["manifest", "page"]) {
      const r = await handleSystemBackup(transact, who(k), new URLSearchParams({ part, table: "public.profiles" }), beginAs)
      assert.equal(r.status, 403, `${k}: the complete backup (${part}) is refused on the server`)
    }
  }
  const exported = await assembleSystemBackup(fetchAs(who("DEV")))
  const file = JSON.parse(exported.text) as BackupManifest & { tables: Record<string, unknown[]> }
  assert.ok(pages > catalog.length, "paged: tables come in several pages")
  assert.equal(file.source, "settings-export")
  assert.deepEqual(file.row_counts, sqlBackup.row_counts, "Settings export = SQL script: row counts")
  assert.deepEqual(file.checksums, sqlBackup.checksums, "…checksums (every value of every row)")
  assert.deepEqual(file.coverage, sqlBackup.coverage, "…coverage")
  assert.equal(file.schema_version, sqlBackup.schema_version, "…schema version")
  assert.deepEqual([file.schemas, file.skipped_schemas], [sqlBackup.schemas, sqlBackup.skipped_schemas], "…schemas and skipped schemas")
  assert.deepEqual(file.storage, sqlBackup.storage, "…the Storage list")
  assert.deepEqual(file.tables, sqlBackup.tables, "…and every row")
  assert.ok(exported.text.includes(BIG), "a 30-digit number exactly")
  // Export Complete Database (CSV): the same verified rows, one CSV per table — Dev only, every value the database's.
  for (const k of ["OWNER", "EMP", "EMP1", "TATA", "ADBLUE"] as const) await assert.rejects(assembleCsvExport(fetchAs(who(k))), /Only Dev can export a complete database backup/, `${k}: the CSV export is refused on the server`)
  const csvExp = await assembleCsvExport(fetchAs(who("DEV")))
  const csvFiles = (await verifyCsvExport(db, csvExp, "CSV export")).files
  assert.equal(csvExp.rows, Object.values(file.row_counts).reduce((a, b) => a + b, 0), "CSV export: every row of the JSON backup")
  const customersCsv = parseCsv(csvFiles.get("core.customers.csv")!.toString("utf8"))
  const col = (rows: (string | null)[][], name: string) => rows[0].indexOf(name)
  assert.ok(customersCsv.some((r) => r[col(customersCsv, "status")] === "ARCHIVED" && r[col(customersCsv, "name")]!.includes('"Quote" \\ back\\slash\nNew line — नमस्ते')), "CSV: archived records and special characters exactly")
  assert.ok([...csvFiles.values()].some((f) => f.toString("utf8").includes(BIG)), "CSV: a 30-digit number exactly")
  for (const t of ["audit.events", "audit.reviews", "core.vehicle_assignments", "core.vehicle_status_periods", "core.customer_status_periods", "public.profiles", "core.profile_customer_access"])
    assert.ok(csvFiles.has(`${t}.csv`), `CSV: ${t} (history, accounts, access) included`)
  // Fails visibly instead of a partial file:
  const hiddenId = (await db.query<{ id: string }>(`select id from core.customers order by id limit 1`)).rows[0].id
  await db.exec(`create policy "hide one" on core.customers as restrictive for select to authenticated using (id <> '${hiddenId}')`)
  await assert.rejects(assembleSystemBackup(fetchAs(who("DEV"))), /row level security hides rows from this account in core\.customers/, "rows hidden by RLS: refused")
  await db.exec(`drop policy "hide one" on core.customers`)
  await db.exec(`alter function private.backup_row_counts() rename to backup_row_counts_away`)
  await assert.rejects(assembleSystemBackup(fetchAs(who("DEV"))), /row-count check isn't installed/, "no verification function: refused")
  await db.exec(`alter function private.backup_row_counts_away() rename to backup_row_counts`)
  // A write AFTER its table was exported: the file is still exactly the manifest's snapshot — accepted, and without it.
  let changed = false
  const snap = await assembleSystemBackup(async (params) => {
    const r = await fetchAs(who("DEV"))(params)
    if (params.part === "page" && params.table === "audit.reviews" && !changed) { // audit.events is already fully exported
      changed = true
      await db.exec(`insert into audit.events (actor_kind, action, module, record_type, record_id) values ('SYSTEM', 'UPDATED', 'System', 'Data', 'midway')`)
    }
    return r
  })
  assert.ok(!snap.text.includes('"midway"'), "a write after the manifest is not in the file (it is the manifest's snapshot)")
  assert.equal(JSON.parse(snap.text).tables["audit.events"].length, (await count(db, "audit.events")) - 1, "…every table as of the manifest")
  // A table changed WHILE it is exported — even changed and changed back (counts equal): the checksum refuses it.
  const vt = (await db.query<{ code: string; name: string }>(`select code, name from core.vehicle_types order by code limit 1`)).rows[0]
  const setName = (name: string) => db.exec(`set session_replication_role = replica; update core.vehicle_types set name = ${`'${name.replace(/'/g, "''")}'`} where code = '${vt.code}'; set session_replication_role = origin;`)
  await assert.rejects(
    assembleSystemBackup(async (params) => {
      const aba = params.part === "page" && params.table === "core.vehicle_types"
      if (aba) await setName(`${vt.name} (changed)`)
      const r = await fetchAs(who("DEV"))(params)
      if (aba) await setName(vt.name) // changed back before the export ends
      return r
    }),
    /core\.vehicle_types: the rows received don't match the manifest's checksum/,
    "H2: a change while exporting (and its undo) is caught by the checksum"
  )
  // A page that was altered in transit is refused the same way.
  await assert.rejects(
    assembleSystemBackup(async (params) => {
      const r = (await fetchAs(who("DEV"))(params)) as { rows?: string[] }
      if (params.part === "page" && params.table === "core.companies" && r.rows?.length) r.rows[0] = r.rows[0].replace(/"name": "/, '"name": "X')
      return r
    }),
    /core\.companies: the rows received don't match the manifest's checksum/,
    "an altered row is refused"
  )
  // A large audit trail: still one valid JSON file, every row.
  await db.exec(`insert into audit.events (actor_kind, action, module, record_type, record_id, label, after)
    select 'SYSTEM', 'UPDATED', 'System', 'Data', 'bulk-' || g, 'Bulk ' || g, jsonb_build_object('i', g, 'text', repeat('x', 200)) from generate_series(1, 20000) g`)
  pages = 0
  const large = await assembleSystemBackup(fetchAs(who("DEV"), { rows: 2000, bytes: 1_500_000 }))
  const largeFile = JSON.parse(large.text) as { tables: Record<string, unknown[]>; row_counts: Record<string, number> }
  assert.equal(largeFile.tables["audit.events"].length, await count(db, "audit.events"), "20,000+ audit events, every one")
  assert.ok(pages >= 10, "in several pages")
  const largeCsv = await verifyCsvExport(db, await assembleCsvExport(fetchAs(who("DEV"), { rows: 2000, bytes: 1_500_000 })), "large CSV export")
  assert.equal(parseCsv(largeCsv.files.get("audit.events.csv")!.toString("utf8")).length - 1, await count(db, "audit.events"), "CSV: 20,000+ audit events, every one — never truncated")

  /* ================================================================ 5. restore */
  const restoreInto = async (target: PGlite, text: string, confirm = RESTORE_CONFIRMATION, dryRun = false) =>
    target.transaction(async (tx) => restoreSystemBackup((async (t: string, p?: unknown[]) => (await tx.query(t, p ?? [])).rows) as Sql, text, { confirm, dryRun }))
  const target = await build()
  const pre = await checkRestore(sqlOf(target), large.text)
  assert.ok(pre.report.ok, `pre-restore report OK: ${pre.report.errors.join("; ")}`)
  assert.ok(pre.report.warnings.some((w) => /will be REPLACED/.test(w)), "the report says which target rows are replaced")
  await assert.rejects(restoreInto(target, large.text, "yes"), /confirm with "REPLACE-ALL-APPLICATION-DATA"/, "explicit confirmation required")
  const beforeDry = await count(target, "audit.events")
  await assert.rejects(restoreInto(target, large.text, RESTORE_CONFIRMATION, true), (e: unknown) => isDryRunRollback(e), "dry run")
  assert.equal(await count(target, "audit.events"), beforeDry, "…keeps nothing")
  const done = await restoreInto(target, large.text)
  assert.equal(done.restored!.tables, catalog.length)
  for (const t of await discoverTables(sql)) {
    const [a, b] = [await tableSummary(sql, t), await tableSummary(sqlOf(target), t)]
    assert.deepEqual(b, a, `${t.name}: restored exactly (rows and checksum)`)
  }
  assert.equal((await target.query<{ n: string }>(`select before ->> 'n' as n from audit.events where id = 'aud_prec'`)).rows[0].n, BIG, "a 30-digit number restored exactly")
  assert.equal((await target.query<{ n: number }>(`select count(*)::int as n from core.profile_customer_access a join public.profiles p on p.id = a.profile_id join core.customers c on c.id = a.customer_id`)).rows[0].n, 1, "relationships intact")
  await assert.rejects(target.exec(`update core.customers set name = 'Changed without an audit event' where id = '${hiddenId}'`), /has no audit event/, "the database's safeguards are back on after the restore")
  await target.exec("rollback").catch(() => undefined)
  // The SQL script's file restores too (into another fresh database).
  const target2 = await build()
  await restoreInto(target2, sqlText)
  for (const t of await discoverTables(sqlOf(target2))) {
    const s2 = await tableSummary(sqlOf(target2), t)
    assert.deepEqual([s2.rows, s2.checksum], [sqlBackup.row_counts[t.name], sqlBackup.checksums[t.name]], `SQL-script file → ${t.name} restored exactly`)
  }
  // Refusals, each changing nothing:
  const cut = large.text.slice(0, Math.floor(large.text.length / 2))
  assert.match((await checkRestore(sqlOf(target2), cut)).report.errors.join(), /isn't valid JSON/, "a cut-off file")
  const altered = JSON.parse(sqlText) as { tables: Record<string, unknown[]> }
  altered.tables["core.customers"].pop()
  assert.match((await checkRestore(sqlOf(target2), JSON.stringify(altered))).report.errors.join(), /core\.customers: \d+ rows in the file, the manifest says/, "a file missing a row")
  const otherSchema = await build((f) => f < "20261202000100") // without the Maintenance tables
  assert.match((await checkRestore(sqlOf(otherSchema), sqlText)).report.errors.join(), /Schema mismatch/, "another schema")
  const noAuth = await build()
  await noAuth.exec(`delete from auth.users`)
  await assert.rejects(restoreInto(noAuth, sqlText), /restore Supabase Auth \(auth\.users\) first/, "missing Auth users: refused, rolled back")
  assert.equal(await count(noAuth, "public.profiles"), 0, "…nothing kept")
  // H3: the tool never restores into a non-local database — the URL checked as the driver reads it, used as checked.
  const noEnv = {}
  assert.throws(() => assertLocalDatabase("postgresql://postgres:x@db.abcdefgh.supabase.co:5432/postgres", noEnv), /not a local database/)
  assert.throws(() => assertLocalDatabase("postgresql://u:p@aws-0-ap-south-1.pooler.supabase.com:6543/postgres", noEnv), /not a local database/)
  assert.throws(() => assertLocalDatabase("postgres:///postgres", noEnv), /has no hostname/, "no hostname (the driver would use PGHOST)")
  assert.throws(() => assertLocalDatabase("postgres:///postgres?host=/tmp", noEnv), /has no hostname/, "…not even with a socket in the query")
  assert.throws(() => assertLocalDatabase("postgres://u:p@localhost/db?host=db.abcdefgh.supabase.co", noEnv), /sets "host" in its query/)
  assert.throws(() => assertLocalDatabase("postgres://u:p@localhost/db?hostaddr=10.0.0.5", noEnv), /sets "hostaddr" in its query/)
  assert.throws(() => assertLocalDatabase("postgres://u:p@127.0.0.1,db.abcdefgh.supabase.co:5432/db", noEnv), /several hosts/)
  assert.throws(() => assertLocalDatabase("mysql://u@127.0.0.1/db", noEnv), /not a postgres:\/\/ URL/)
  assert.throws(() => assertLocalDatabase("postgresql://postgres:postgres@127.0.0.1:54322/postgres", { PGHOST: "db.abcdefgh.supabase.co" }), /PGHOST=db\.abcdefgh\.supabase\.co is set/, "a remote PGHOST is refused")
  assert.throws(() => assertLocalDatabase("postgresql://postgres:postgres@127.0.0.1:54322/postgres", { PGSERVICE: "prod" }), /PGSERVICE=prod is set/)
  assert.deepEqual(assertLocalDatabase("postgresql://postgres:pw@127.0.0.1:54322/postgres", { PGHOST: "localhost" }), { host: "127.0.0.1", port: 54322, database: "postgres", username: "postgres", password: "pw" })
  assert.deepEqual(assertLocalDatabase("postgres://me@%2Ftmp%2Fpg:5433/erp", noEnv), { host: "/tmp/pg", port: 5433, database: "erp", username: "me", password: "", path: "/tmp/pg/.s.PGSQL.5433" }, "a Unix socket")
  assert.deepEqual(assertLocalDatabase("postgres://me:p%40ss@[::1]:5434/erp", noEnv), { host: "::1", port: 5434, database: "erp", username: "me", password: "p@ss" }, "IPv6 loopback, encoded password")
  // The driver connects exactly where the check said — PGHOST in the environment can't move it.
  const before = process.env.PGHOST
  process.env.PGHOST = "db.abcdefgh.supabase.co"
  const driver = postgres({ ...assertLocalDatabase("postgresql://postgres:pw@127.0.0.1:54322/postgres", noEnv), max: 1 })
  assert.deepEqual([driver.options.host, driver.options.port], [["127.0.0.1"], [54322]], "the driver uses the validated host and port, not PGHOST")
  await driver.end()
  if (before === undefined) delete process.env.PGHOST
  else process.env.PGHOST = before
  // …and after connecting, the server's own view (a socket or loopback only); the superuser check stays (above).
  await assertLocalServer(sqlOf(target))
  // The address classes are PostgreSQL's own (inet containment), checked on the real server…
  const classOf = async (ip: string) => (await db.query<{ loopback: boolean; private: boolean }>(
    `select coalesce($1::inet <<= any ('{127.0.0.0/8,::1/128,::ffff:127.0.0.0/104}'::inet[]), false) as loopback,
            coalesce($1::inet <<= any ('{10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7}'::inet[]), false) as private`, [ip])).rows[0]
  for (const [ip, loopback, priv] of [["127.0.0.1", true, false], ["127.0.1.1", true, false], ["::1", true, false], ["::ffff:127.0.0.1", true, false],
    ["172.17.0.2", false, true], ["172.18.0.5", false, true], ["192.168.65.3", false, true], ["10.0.4.7", false, true], ["fd00::5", false, true],
    ["172.32.0.1", false, false], ["13.234.1.2", false, false], ["2600:1f18::1", false, false]] as const)
    assert.deepEqual(await classOf(ip), { loopback, private: priv }, `${ip}: loopback ${loopback}, private ${priv}`)
  // The container proof is valid SQL and answers "no" on a server that isn't in a container (this one).
  assert.equal((await db.query<{ yes: boolean }>(`select pg_stat_file('/.dockerenv', true) is not null or pg_stat_file('/run/.containerenv', true) is not null as yes`)).rows[0].yes, false, "no container here")
  // …and the decision, with the server's answers stood in (PGlite has no network address and no container to ask).
  const fake = (addr: string | null, container: boolean | "denied" = false) => (async (q: string) => {
    if (q.includes("pg_stat_file")) {
      if (container === "denied") throw new Error("permission denied for function pg_stat_file")
      return [{ yes: container }]
    }
    const c = addr === null ? { loopback: false, private: false } : await classOf(addr)
    return [{ addr, ...c }]
  }) as unknown as Sql
  await assertLocalServer(fake(null)) // a Unix socket
  await assertLocalServer(fake("127.0.0.1")) // normal localhost
  await assertLocalServer(fake("::1"))
  await assertLocalServer(fake("172.17.0.2", true)) // Docker port mapping (docker run -p / supabase start): container bridge address
  await assertLocalServer(fake("192.168.65.3", true)) // Docker Desktop's VM network
  await assertLocalServer(fake("fd00::5", true)) // an IPv6 container network
  await assert.rejects(assertLocalServer(fake("10.20.30.40")), /arrived at 10\.20\.30\.40.*not a local Docker \/ Podman container/, "a private address without a container: a tunnel (ssh -L / port-forward) — refused")
  await assert.rejects(assertLocalServer(fake("172.17.0.2")), /a forwarded port to another machine's network/, "a Docker-like address alone proves nothing — refused")
  await assert.rejects(assertLocalServer(fake("172.17.0.2", "denied")), /can't let the server prove it runs in a local container/, "no superuser to ask the server — refused")
  await assert.rejects(assertLocalServer(fake("13.234.1.2", true)), /a public address: a tunnel to another machine/, "a public address is refused even from a container")
  await assert.rejects(assertLocalServer(fake("172.32.0.1", true)), /a public address/, "just outside 172.16/12 is public")

  /* ================================================================ 6. future-proof: a NEW schema, tables and column — no backup code changed */
  // What a future migration would do (applied to the source AND, as the migration would be, to the restore target).
  const FUTURE_DDL = `
    create schema fleet_rental;
    grant usage on schema fleet_rental to authenticated;
    create type fleet_rental.contract_state as enum ('DRAFT', 'ACTIVE', 'CLOSED');
    create table fleet_rental.contracts (
      id text primary key, customer_id text not null references core.customers (id), state fleet_rental.contract_state not null,
      monthly_rate numeric(40, 12), rate_float double precision, starts_on date, ends_at timestamptz, tags text[], terms jsonb, notes text,
      document bytea, duration interval, ip inet, slot int4range, ref uuid, serial_no bigint generated always as identity,
      total_with_tax numeric generated always as (monthly_rate * 1.18) stored);
    alter table fleet_rental.contracts enable row level security;
    create policy "staff read contracts" on fleet_rental.contracts for select to authenticated using (true);
    create table fleet_rental.contract_events (contract_id text references fleet_rental.contracts (id), happened_at timestamptz, note text); -- no primary key
    create table fleet_rental.empty_future (id int primary key, label text);
    create table fleet_rental.readings (id int, on_day date, km numeric, primary key (id, on_day)) partition by range (on_day);
    create table fleet_rental.readings_2026 partition of fleet_rental.readings for values from ('2026-01-01') to ('2027-01-01');
    grant select on all tables in schema fleet_rental to authenticated;
    alter table core.customers add column loyalty_tier text; -- a new column on an existing table`
  const fut = await build()
  await seed(fut)
  const futSql = sqlOf(fut)
  const [c1, c2] = (await fut.query<{ id: string }>(`select id from core.customers order by status = 'ARCHIVED' desc, id limit 2`)).rows.map((r) => r.id) // c1: the archived one
  await fut.exec(FUTURE_DDL)
  const HUGE = "12345678901234567890123456.123456789012"
  await fut.exec(`
    set session_replication_role = replica;
    insert into fleet_rental.contracts (id, customer_id, state, monthly_rate, rate_float, starts_on, ends_at, tags, terms, notes, document, duration, ip, slot, ref) values
      ('ctr_1', '${c2}', 'ACTIVE', ${HUGE}, 1.5e300, '2026-12-01', 'infinity', '{"a,b","c\\"d",NULL}', '{"nested": {"tiny": 1e-30, "big": 98765432109876543210.5}, "arr": [1, null, "x"]}',
       E'line1\\nline2 "q" \\\\ — नमस्ते 😀', '\\xdeadbeef00', '1 year 2 mons 3 days 04:05:06.789', '192.168.1.0/24', '[10,20)', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'),
      ('ctr_2', '${c2}', 'DRAFT', 'NaN', '-Infinity', null, null, '{}', 'null', '', '\\x', null, null, 'empty', null),
      ('ctr_3', '${c1}', 'CLOSED', -0.000000000001, 'NaN', '-infinity', '2019-01-01 00:00:00+05:30', null, '[]', null, null, '-1 day', '::1', '(,5]', null);
    insert into fleet_rental.contract_events values ('ctr_1', '2026-12-01 10:00+00', 'signed'), ('ctr_1', '2026-12-01 10:00+00', 'signed'), (null, null, null);
    insert into fleet_rental.readings values (1, '2026-03-01', 1000.5), (2, '2026-04-01', 2000.25);
    update core.customers set loyalty_tier = 'GOLD' where id = '${c2}';
    -- Not ERP data: a platform schema's table, and a table owned by an extension — skipped, and named.
    create schema realtime; create table realtime.messages (id int primary key); insert into realtime.messages values (1);
    create table fleet_rental.ext_owned (id int primary key); alter extension btree_gist add table fleet_rental.ext_owned;
    set session_replication_role = origin;`)
  const futTables = (await discoverTables(futSql)).map((t) => t.name)
  for (const t of ["fleet_rental.contracts", "fleet_rental.contract_events", "fleet_rental.empty_future", "fleet_rental.readings"]) assert.ok(futTables.includes(t), `${t}: discovered automatically`)
  for (const t of ["fleet_rental.readings_2026", "fleet_rental.ext_owned", "realtime.messages"]) assert.ok(!futTables.includes(t), `${t}: not exported (partition / extension / platform)`)
  // The SQL script, unchanged:
  await fut.exec(BACKUP_SQL)
  const futSqlText = (await fut.query<{ t: string }>(`select pg_temp.vt_system_backup()::text as t`)).rows[0].t
  const futBackup = JSON.parse(futSqlText) as BackupManifest & { tables: Record<string, Record<string, unknown>[]> }
  assert.deepEqual(futBackup.coverage.map((c) => c.table), futTables, "02: every discovered table, the new ones included")
  assert.deepEqual(futBackup.schemas, [...new Set(futTables.map((t) => t.split(".")[0]))], "02: the new schema listed")
  assert.ok(futBackup.schemas.includes("fleet_rental"))
  const cov = (t: string) => futBackup.coverage.find((c) => c.table === t)!
  assert.deepEqual(cov("core.customers").columns.at(-1), { name: "loyalty_tier", type: "text", not_null: false, generated: false, identity: false }, "the new column, with its definition")
  assert.equal(futBackup.tables["core.customers"].find((c) => c.id === c2)!.loyalty_tier, "GOLD", "…and its value")
  assert.ok(futBackup.tables["core.customers"].every((c) => "loyalty_tier" in c), "…in every row")
  assert.deepEqual(cov("fleet_rental.contracts").columns.filter((c) => c.generated || c.identity).map((c) => [c.name, c.generated, c.identity]), [["serial_no", false, true], ["total_with_tax", true, false]], "identity and generated columns flagged")
  assert.equal(cov("fleet_rental.contracts").columns.find((c) => c.name === "monthly_rate")!.type, "numeric(40,12)", "column types")
  assert.equal(futBackup.row_counts["fleet_rental.contracts"], 3)
  assert.equal(futBackup.row_counts["fleet_rental.contract_events"], 3, "a table without a primary key: every row, duplicates kept")
  assert.match(cov("fleet_rental.contract_events").note ?? "", /no primary key/)
  assert.deepEqual([futBackup.row_counts["fleet_rental.empty_future"], futBackup.tables["fleet_rental.empty_future"]], [0, []], "an empty new table is included")
  assert.equal(futBackup.row_counts["fleet_rental.readings"], 2, "a partitioned table once, through its parent")
  assert.ok(futSqlText.includes(HUGE), "a 38-digit numeric(40,12) exactly")
  assert.ok(futBackup.tables["fleet_rental.contracts"].some((c) => c.customer_id === c1), "rows tied to an archived customer")
  assert.deepEqual(futBackup.skipped_schemas.filter((x) => ["fleet_rental", "realtime"].includes(x.schema)), [
    { schema: "fleet_rental", tables: 1, reason: "tables created by a PostgreSQL extension" },
    { schema: "realtime", tables: 1, reason: "PostgreSQL / Supabase platform schema" },
  ], "skipped tables are named, never silent")
  for (const t of await discoverTables(futSql)) {
    assert.equal(futBackup.row_counts[t.name], await count(fut, t.name), `${t.name}: count`)
    assert.equal(futBackup.checksums[t.name], (await tableSummary(futSql, t)).checksum, `${t.name}: checksum`)
  }
  // The read-only Production preflight (38) predicts exactly this: the same tables exported, the same schemas skipped.
  const preflight = (await fut.query<{ schema: string; decision: string; tables: number; no_primary_key: string | null }>(readFileSync(new URL("production-readonly/38-backup-discovery-preflight.sql", SCRIPTS), "utf8"))).rows
  assert.equal(preflight.filter((r) => r.decision === "EXPORTED").reduce((a, r) => a + Number(r.tables), 0), futTables.length, "38: the number of exported tables = discovery's")
  assert.deepEqual(preflight.filter((r) => r.decision === "EXPORTED").map((r) => r.schema), futBackup.schemas, "38: the exported schemas = the backup's")
  assert.deepEqual(preflight.filter((r) => r.decision !== "EXPORTED").map((r) => [r.schema, Number(r.tables)]), futBackup.skipped_schemas.map((x) => [x.schema, x.tables]), "38: the skipped schemas = the backup's")
  assert.equal(preflight.find((r) => r.schema === "fleet_rental" && r.decision === "EXPORTED")!.no_primary_key, "contract_events", "38: names tables without a primary key")
  // The database's count function (the third copy of the rule) finds the same tables.
  const futTransact = transactOf(fut)
  const counted = await fut.transaction(async (tx) => {
    const s = (async (text: string, params?: unknown[]) => (await tx.query(text, params ?? [])).rows) as Sql
    await beginAs(s, who("DEV"))
    return s<{ table_name: string }>(`select table_name from private.backup_row_counts()`)
  })
  assert.deepEqual(counted.map((r) => r.table_name), futTables, "private.backup_row_counts() discovers the same tables")
  // Settings → Data → Complete database backup, unchanged — tiny pages, so the key-less table pages by position.
  const futFetch = async (params: Record<string, string>) => {
    const { status, body } = await handleSystemBackup(futTransact, who("DEV"), new URLSearchParams(params), beginAs, { rows: 2, bytes: 4000 })
    const parsed = JSON.parse(body) as { error?: { message: string } }
    if (status !== 200) throw new Error(parsed.error?.message ?? String(status))
    return parsed
  }
  // A future table whose migration forgot to let Dev read it: the Settings export stops and names it (02 still has it).
  await fut.exec(`create table fleet_rental.secret_notes (id int primary key, body text); insert into fleet_rental.secret_notes values (1, 'x');`)
  await assert.rejects(assembleSystemBackup(futFetch), /can't read fleet_rental\.secret_notes .*Its migration must let Dev read it/, "an unreadable new table: refused, named — never skipped")
  await fut.exec(`grant select on fleet_rental.secret_notes to authenticated`)
  const futExport = await assembleSystemBackup(futFetch)
  const futFile = JSON.parse(futExport.text) as typeof futBackup
  const futSqlText2 = (await fut.query<{ t: string }>(`select pg_temp.vt_system_backup()::text as t`)).rows[0].t
  const futBackup2 = JSON.parse(futSqlText2) as typeof futBackup
  assert.ok(futFile.coverage.some((c) => c.table === "fleet_rental.secret_notes"), "…once readable, included")
  for (const k of ["row_counts", "checksums", "coverage", "schemas", "skipped_schemas", "schema_version", "storage", "tables"] as const)
    assert.deepEqual(futFile[k], futBackup2[k], `Settings export = SQL script with the new schema: ${k}`)
  // The CSV export picks the new schema, tables and column up the same way — and keeps unusual values exactly.
  const futCsv = (await verifyCsvExport(fut, await assembleCsvExport(futFetch), "CSV export, new schema")).files
  const contracts = parseCsv(futCsv.get("fleet_rental.contracts.csv")!.toString("utf8"))
  const ctr1 = contracts.find((r) => r[0] === "ctr_1")!
  const cell = (name: string) => ctr1[contracts[0].indexOf(name)]
  assert.equal(cell("monthly_rate"), HUGE, "CSV: numeric(40,12) exactly")
  assert.equal(cell("notes"), 'line1\nline2 "q" \\ — नमस्ते 😀', "CSV: line breaks, quotes, backslash, Unicode")
  assert.equal(cell("starts_on"), "2026-12-01", "CSV: a date")
  assert.equal(cell("ends_at"), "infinity", "CSV: timestamptz infinity")
  assert.equal(cell("tags"), '["a,b", "c\\"d", null]', "CSV: text[] with commas, quotes and NULL")
  assert.ok(cell("terms")!.includes("98765432109876543210.5"), "CSV: jsonb numbers exactly")
  assert.equal(contracts.find((r) => r[0] === "ctr_2")![contracts[0].indexOf("monthly_rate")], "NaN", "CSV: numeric NaN")
  assert.equal(parseCsv(futCsv.get("fleet_rental.contract_events.csv")!.toString("utf8")).length - 1, 3, "CSV: a table without a primary key — every row, duplicates kept")
  assert.deepEqual(parseCsv(futCsv.get("fleet_rental.empty_future.csv")!.toString("utf8")), [["id", "label"]], "CSV: an empty table has its header")
  assert.ok(parseCsv(futCsv.get("core.customers.csv")!.toString("utf8"))[0].includes("loyalty_tier"), "CSV: the new column")
  // Restore into a database built the same way (the migrations + the future migration): exact, the new data included.
  const futTarget = await build()
  await futTarget.exec(FUTURE_DDL + `
; create table fleet_rental.secret_notes (id int primary key, body text);`)
  const futRestore = (text: string, dryRun = false) =>
    futTarget.transaction(async (tx) => restoreSystemBackup((async (t: string, p?: unknown[]) => (await tx.query(t, p ?? [])).rows) as Sql, text, { confirm: RESTORE_CONFIRMATION, dryRun }))
  const futPre = await checkRestore(sqlOf(futTarget), futExport.text)
  assert.ok(futPre.report.ok, `compatible target: ${futPre.report.errors.join("; ")}`)
  await assert.rejects(futRestore(futExport.text, true), (e: unknown) => isDryRunRollback(e), "dry run")
  assert.equal(await count(futTarget, "fleet_rental.contracts"), 0, "…keeps nothing")
  await futRestore(futExport.text)
  for (const t of await discoverTables(futSql)) assert.deepEqual(await tableSummary(sqlOf(futTarget), t), await tableSummary(futSql, t), `${t.name}: restored exactly`)
  const one = async (q: string) => Object.values((await futTarget.query<Record<string, unknown>>(q)).rows[0])[0]
  assert.equal(await one(`select monthly_rate::text from fleet_rental.contracts where id = 'ctr_1'`), HUGE, "numeric(40,12) restored exactly")
  assert.equal(await one(`select monthly_rate::text from fleet_rental.contracts where id = 'ctr_2'`), "NaN", "numeric NaN")
  assert.deepEqual((await futTarget.query<{ f: string }>(`select rate_float::text as f from fleet_rental.contracts order by id`)).rows.map((r) => r.f), ["1.5e+300", "-Infinity", "NaN"], "float8 incl. ±Infinity / NaN")
  assert.equal(await one(`select encode(document, 'hex') from fleet_rental.contracts where id = 'ctr_1'`), "deadbeef00", "bytea")
  assert.equal(await one(`select duration::text from fleet_rental.contracts where id = 'ctr_1'`), "1 year 2 mons 3 days 04:05:06.789", "interval")
  assert.equal(await one(`select tags::text from fleet_rental.contracts where id = 'ctr_1'`), '{"a,b","c\\"d",NULL}', "text[] with commas, quotes and NULL")
  assert.equal(await one(`select ends_at::text from fleet_rental.contracts where id = 'ctr_1'`), "infinity", "timestamptz infinity")
  assert.equal(await one(`select (terms #>> '{nested,big}') from fleet_rental.contracts where id = 'ctr_1'`), "98765432109876543210.5", "jsonb numbers exactly")
  assert.equal(await one(`select notes from fleet_rental.contracts where id = 'ctr_1'`), 'line1\nline2 "q" \\ — नमस्ते 😀', "special characters")
  assert.equal(await one(`select total_with_tax::text from fleet_rental.contracts where id = 'ctr_1'`), await (async () => Object.values((await fut.query<Record<string, unknown>>(`select total_with_tax::text from fleet_rental.contracts where id = 'ctr_1'`)).rows[0])[0])(), "generated column recomputed")
  assert.equal(await one(`select count(*)::int from only fleet_rental.readings_2026`), 2, "partitioned rows routed to their partition")
  assert.equal(await one(`select loyalty_tier from core.customers where id = '${c2}'`), "GOLD", "the new column's value")
  assert.equal(await one(`select count(*)::int from fleet_rental.contract_events where note = 'signed'`), 2, "duplicate rows of a key-less table kept")
  await futTarget.exec(`set session_replication_role = replica; insert into fleet_rental.contracts (id, customer_id, state) values ('ctr_new', '${c2}', 'DRAFT'); set session_replication_role = origin;`)
  assert.ok(Number(await one(`select serial_no from fleet_rental.contracts where id = 'ctr_new'`)) > Number(await one(`select max(serial_no) from fleet_rental.contracts where id <> 'ctr_new'`)), "identity sequence moved past the restored values")
  // Incompatible targets are refused by name — nothing silently discarded.
  const bare = await build()
  const bareErrors = async () => (await checkRestore(sqlOf(bare), futExport.text)).report.errors.join("\n")
  let errs = await bareErrors()
  assert.match(errs, /fleet_rental\.contracts: in the backup \(3 rows\) but not in this database — its rows would be lost/, "a table the target lacks: refused, named")
  assert.match(errs, /core\.customers: column\(s\) loyalty_tier are in the backup but not in this database/, "a column the target lacks: refused, named")
  await bare.exec(FUTURE_DDL.replace("alter table core.customers add column loyalty_tier text;", "") + `
; create table fleet_rental.secret_notes (id int primary key, body text); alter table core.customers add column loyalty_tier integer;`)
  errs = await bareErrors()
  assert.match(errs, /core\.customers\.loyalty_tier: type text in the backup, integer in this database/, "a column of another type: refused, named")
  await bare.exec(`alter table core.customers drop column loyalty_tier; alter table core.customers add column loyalty_tier text; alter table fleet_rental.contracts add column extra text;`)
  errs = await bareErrors()
  assert.match(errs, /fleet_rental\.contracts: column\(s\) extra are in this database but not in the backup/, "an extra column in the target: refused, named")
  await bare.exec(`alter table fleet_rental.contracts drop column extra; create table fleet_rental.only_here (id int primary key);`)
  assert.match(await bareErrors(), /fleet_rental\.only_here: in this database but not in the backup/, "an extra table in the target: refused, named")
  await bare.exec(`drop table fleet_rental.only_here`)
  assert.equal(await bareErrors(), "", "once the target matches, the file is accepted")
  // CSV: NULL and empty text stay different; a carriage return, a leading space and a comma are quoted and kept.
  await fut.exec(`insert into fleet_rental.empty_future values (1, ''), (2, null), (3, ' lead, "q"' || chr(13) || chr(10) || 'x')`)
  const lastCsv = (await verifyCsvExport(fut, await assembleCsvExport(futFetch), "CSV export, NULL vs empty")).files
  assert.equal(lastCsv.get("fleet_rental.empty_future.csv")!.toString("utf8"), '\uFEFFid,label\n1,""\n2,\n3," lead, ""q""\r\nx"\n', "CSV: NULL (empty) ≠ empty text (\"\")")
  for (const d of [fut, futTarget, bare]) await d.close()

  console.log(`system backup: discovery (no table list) = every table the migrations create (${catalog.length}); a NEW schema, tables (unusual types, no primary key, empty, partitioned) and column exported by the SQL script and the Settings export unchanged and restored exactly, skipped schemas named, incompatible targets refused by name; SQL script and Settings export identical and complete (accounts, grants, audit, archived, ended, Storage list, no secrets), explicit failures (RLS, unreadable, hidden rows, missing check, changing data), paging and a large audit trail, Dev-only on the server; the CSV export (one file per table + manifest in a ZIP) = the database cell by cell, NULL vs empty, unusual values, the new schema, 20,000+ rows; restore exact (counts, checksums, foreign keys, 30-digit number) with its refusals: all checks passed`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
