/**
 * Complete database backup (owner, 3 Dec 2026): every application table, every column, every row, as stored — the
 * `vishal-erp-system-backup` format, shared with supabase/scripts/02-backup-business-data.sql and read by the restore
 * tool (restore-system-backup.ts).
 *
 * DISCOVERED, never listed (4 Dec 2026): every table of every schema that isn't PostgreSQL's or the Supabase platform's
 * (APP_TABLE_WHERE) is exported with every column and row — a new module, schema, table or column is included with no
 * code change. Tables without a primary key are exported too (ordered by their content). Skipped schemas are named.
 *
 * Settings → Data → "Complete database backup" (Dev only): GET /api/erp/backup — the manifest first, then each table in
 * pages (by primary key, capped by size, so no response is too large), assembled into one JSON file in the browser
 * (src/lib/backup/assemble-system-backup.ts). It runs as the signed-in Dev under row level security — no bypass, no
 * service key — and proves nothing was hidden: private.backup_row_counts() (migration 20261203000000, DEV only, counts
 * past RLS) must equal the rows Dev sees, table by table, or the export fails. Rows travel as the database's own JSON
 * text (never re-encoded), so numbers keep every digit.
 *
 * Consistency (review fixes H2 / M1, 3 Dec 2026): every request runs in ONE read-only REPEATABLE READ transaction, so
 * the manifest's counts, checksums and the hidden-row comparison all come from a single snapshot (a concurrent write
 * can't make the comparison claim hidden rows). Separate requests are separate snapshots: the browser checks every
 * table's received rows against the manifest's checksum, so the file is exactly the manifest's snapshot or nothing.
 *
 * NOT in it (by design, said in the file's `excluded`): Supabase Auth (auth.* — sign-in identities and tokens: back them up
 * with the administrative procedure, never in this file), Storage file contents (only their list), and schema objects
 * (functions, policies, triggers…: a restore goes into a database built from supabase/migrations).
 */
import type { RequestIdentity } from "@/lib/request-scope"
import type { Transact } from "@/lib/server/erp/engine"
import type { Sql } from "@/lib/server/erp/tables"

export const BACKUP_FORMAT = "vishal-erp-system-backup"
/** 2 (4 Dec 2026): tables discovered in every application schema (no fixed list), column definitions, tables without a primary key, skipped schemas. */
export const BACKUP_FORMAT_VERSION = 2

/**
 * Schemas that belong to PostgreSQL or the Supabase platform — never ERP data. Every OTHER schema's tables are the ERP's
 * and are exported automatically: a new module, schema, table or column needs no change here. (pg_* and
 * information_schema are PostgreSQL's own.) The same list is in 02-backup-business-data.sql and migration
 * 20261203000000 — check:system-backup keeps the three equal. A skipped schema that holds tables is NAMED in every
 * backup's `skipped_schemas`, never dropped silently.
 */
export const PLATFORM_SCHEMAS = [
  "_analytics", "_realtime", "_supavisor", "auth", "cron", "extensions", "graphql", "graphql_public", "net", "pgbouncer", "pgmq",
  "pgsodium", "pgsodium_masks", "pgtle", "realtime", "repack", "storage", "supabase_functions", "supabase_migrations", "tiger",
  "tiger_data", "topology", "vault",
] as const
const PLATFORM_SQL = `array[${PLATFORM_SCHEMAS.map((x) => `'${x}'`).join(", ")}]`

/**
 * THE rule for "an application table" (aliases: c = pg_class, n = pg_namespace) — the same text in 02 and the migration:
 * an ordinary or partitioned table (a partition's rows are read through its parent, once), outside PostgreSQL's and the
 * platform's schemas, not created by an extension (e.g. PostGIS's spatial_ref_sys).
 */
export const APP_TABLE_WHERE = `c.relkind in ('r', 'p') and not c.relispartition
    and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and n.nspname <> all (${PLATFORM_SQL})
    and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.objid = c.oid and d.deptype = 'e')`

/** What the file never holds, and why — written into every backup. */
export const EXCLUDED = [
  "Supabase Auth (auth.users, auth.identities, sessions): sign-in identities and tokens — preserve them with the administrative procedure (docs/DATABASE_BACKUP_AND_RESTORE.md), never in this file. public.profiles (accounts, roles, status) IS included.",
  "Storage file contents: only the list of buckets and objects (`storage`). Download the files themselves separately (docs).",
  "Schema objects (functions, triggers, policies, constraints, indexes, enums, grants, roles): restore into a database built from supabase/migrations (or a schema dump) with the same schema_version (docs).",
  "PostgreSQL's and Supabase's own schemas and extension-owned tables: each skipped schema that holds tables is named in `skipped_schemas`.",
]

export interface BackupColumn {
  name: string
  type: string
  not_null: boolean
  generated: boolean
  identity: boolean
}
export interface BackupTable {
  name: string
  columns: BackupColumn[]
  primaryKey: string[]
}
export interface CoverageEntry {
  table: string
  schema: string
  status: "exported"
  rows: number
  columns: BackupColumn[]
  primary_key: string[]
  note: string | null
}
export interface SkippedSchema {
  schema: string
  tables: number
  reason: string
}
export interface BackupManifest {
  format: typeof BACKUP_FORMAT
  format_version: number
  source: "settings-export" | "sql-script"
  exported_at: string
  schema_version: string
  scope: string
  row_verification: string
  schemas: string[]
  skipped_schemas: SkippedSchema[]
  row_counts: Record<string, number>
  checksums: Record<string, string>
  coverage: CoverageEntry[]
  storage: unknown
  excluded: string[]
}

/** The schema fingerprint — the same expression in 02-backup-business-data.sql. A restore needs an identical one. */
export const SCHEMA_FINGERPRINT_SQL = `select 'md5:' || md5(coalesce(string_agg(n.nspname || '.' || c.relname || '.' || a.attname || ':' || format_type(a.atttypid, a.atttypmod)
    || case when a.attgenerated <> '' then ':generated' else '' end, ',' order by n.nspname collate "C", c.relname collate "C", a.attname collate "C"), '')) as v
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where ${APP_TABLE_WHERE}`

/** Schemas whose tables are NOT exported (platform schemas, extension-owned tables) — named in every backup. Same in 02. */
export const SKIPPED_SCHEMAS_SQL = `select n.nspname as schema, count(*)::int as tables,
    case when n.nspname = any (${PLATFORM_SQL}) then 'PostgreSQL / Supabase platform schema' else 'tables created by a PostgreSQL extension' end as reason
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and not c.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and not (${APP_TABLE_WHERE})
  group by 1, 3 order by n.nspname collate "C", 3`

/** Every application table in the database (APP_TABLE_WHERE), its columns and its primary key (empty: none). */
export async function discoverTables(sql: Sql): Promise<BackupTable[]> {
  const rows = await sql<{ name: string; columns: string; pk: string }>(
    `select n.nspname || '.' || c.relname as name,
       coalesce((select jsonb_agg(jsonb_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'not_null', a.attnotnull,
                   'generated', a.attgenerated <> '', 'identity', a.attidentity <> '') order by a.attnum)
                 from pg_catalog.pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '[]'::jsonb)::text as columns,
       coalesce((select jsonb_agg(a.attname order by array_position(i.indkey::int2[], a.attnum))
                 from pg_catalog.pg_index i join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
                 where i.indrelid = c.oid and i.indisprimary), '[]'::jsonb)::text as pk
     from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where ${APP_TABLE_WHERE}
     order by n.nspname collate "C", c.relname collate "C"`
  )
  return rows.map((r) => ({ name: r.name, columns: JSON.parse(r.columns) as BackupColumn[], primaryKey: JSON.parse(r.pk) as string[] }))
}

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`
/** schema.table → "schema"."table" (from discovered names only — never user input). */
export const qualified = (name: string) => {
  const dot = name.indexOf(".")
  return `${quoteIdent(name.slice(0, dot))}.${quoteIdent(name.slice(dot + 1))}`
}
/**
 * The order every backup uses (and the restore checks): the primary key as JSON text, byte order — or, for a table
 * without one, the whole row's JSON text (identical duplicate rows are interchangeable, so the checksum is still exact).
 */
export const keyExpr = (t: BackupTable) =>
  t.primaryKey.length ? `jsonb_build_array(${t.primaryKey.map((c) => `x.${quoteIdent(c)}`).join(", ")})::text collate "C"` : `to_jsonb(x)::text collate "C"`
const NO_KEY_NOTE = "no primary key: rows are ordered and checked by their full content; identical duplicate rows are kept"

export async function schemaVersion(sql: Sql) {
  return (await sql<{ v: string }>(SCHEMA_FINGERPRINT_SQL))[0].v
}

export const skippedSchemas = async (sql: Sql) => sql<SkippedSchema>(SKIPPED_SCHEMAS_SQL)

/** One table's rows in backup order → [count, checksum]. The checksum covers every column of every row. */
export async function tableSummary(sql: Sql, t: BackupTable) {
  const [r] = await sql<{ n: number | string; checksum: string }>(
    `select count(*) as n, md5(coalesce(jsonb_agg(to_jsonb(x) order by ${keyExpr(t)}), '[]'::jsonb)::text) as checksum from ${qualified(t.name)} x`
  )
  return { rows: Number(r.n), checksum: r.checksum }
}

/**
 * The manifest of a Settings export (run as the signed-in Dev, RLS on): every table's visible rows, proven complete by
 * private.backup_row_counts() — otherwise it throws, and no file is made.
 */
export async function settingsManifest(sql: Sql): Promise<BackupManifest> {
  // The hidden-row comparison and the checksums are only meaningful from one snapshot (handleSystemBackup sets it).
  const [iso] = await sql<{ level: string }>(`select current_setting('transaction_isolation') as level`)
  if (iso.level !== "repeatable read" && iso.level !== "serializable")
    throw new Error(`The complete backup's checks are inconclusive: they must run in one snapshot (REPEATABLE READ), not "${iso.level}". Nothing was exported.`)
  const tables = await discoverTables(sql)
  const [fn] = await sql<{ ok: boolean }>(`select to_regprocedure('private.backup_row_counts()') is not null and to_regprocedure('private.backup_storage_manifest()') is not null as ok`)
  if (!fn.ok)
    throw new Error("The complete backup can't prove it holds every row: the database's row-count check isn't installed (migration 20261203000000_backup_verification.sql). Nothing was exported — use supabase/scripts/02-backup-business-data.sql in the SQL Editor meanwhile.")
  const trueCounts = new Map((await sql<{ table_name: string; row_count: number | string }>(`select table_name, row_count from private.backup_row_counts()`)).map((r) => [r.table_name, Number(r.row_count)]))
  // The database function and this code must find the same tables (the same rule) — otherwise a table could be missed.
  const differ = [...trueCounts.keys()].filter((n) => !tables.some((t) => t.name === n))
  if (differ.length) throw new Error(`The complete backup stopped: the database's table list and the export's differ (${differ.join(", ")}). Nothing was exported.`)
  const row_counts: Record<string, number> = {}
  const checksums: Record<string, string> = {}
  const coverage: CoverageEntry[] = []
  const hidden: string[] = []
  for (const t of tables) {
    let s: { rows: number; checksum: string }
    try {
      s = await tableSummary(sql, t)
    } catch (e) {
      // e.g. a new table whose migration gave Dev no read access: said, by name — never skipped.
      throw new Error(`The complete backup stopped: this account can't read ${t.name} (${(e as Error).message}). Its migration must let Dev read it. Nothing was exported.`)
    }
    const truth = trueCounts.get(t.name)
    if (truth === undefined || truth !== s.rows) hidden.push(`${t.name} (sees ${s.rows} of ${truth ?? "?"})`)
    row_counts[t.name] = s.rows
    checksums[t.name] = s.checksum
    coverage.push(coverageOf(t, s.rows))
  }
  // One snapshot for both counts (REPEATABLE READ; the count function is STABLE), so a difference is RLS, not a write.
  if (hidden.length) throw new Error(`The complete backup stopped: row level security hides rows from this account in ${hidden.join(", ")}. Nothing was exported.`)
  const [st] = await sql<{ m: string }>(`select private.backup_storage_manifest()::text as m`)
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    source: "settings-export",
    exported_at: (await sql<{ now: string }>(`select to_jsonb(now()) #>> '{}' as now`))[0].now,
    schema_version: await schemaVersion(sql),
    scope: "complete system backup: every application table (discovered), every column, every row",
    row_verification: "every table's rows counted past row level security (private.backup_row_counts) = the rows exported",
    schemas: [...new Set(tables.map((t) => t.name.slice(0, t.name.indexOf("."))))],
    skipped_schemas: await skippedSchemas(sql),
    row_counts,
    checksums,
    coverage,
    storage: JSON.parse(st.m),
    excluded: EXCLUDED,
  }
}

const coverageOf = (t: BackupTable, rows: number): CoverageEntry => ({
  table: t.name,
  schema: t.name.slice(0, t.name.indexOf(".")),
  status: "exported",
  rows,
  columns: t.columns,
  primary_key: t.primaryKey,
  note: t.primaryKey.length ? null : NO_KEY_NOTE,
})

/**
 * Up to `maxRows` rows of a table after `after` (the previous page's cursor), capped near `maxBytes` of JSON. The cursor
 * is the last row's key, or — for a table without a primary key — the number of rows already sent.
 */
export async function tablePage(sql: Sql, name: string, after: string | null, maxRows: number, maxBytes: number) {
  const t = (await discoverTables(sql)).find((x) => x.name === name)
  if (!t) throw new Error(`No table ${name} in this database.`)
  const keyed = t.primaryKey.length > 0
  const offset = keyed || after === null ? 0 : Number(after)
  if (!keyed && (!Number.isSafeInteger(offset) || offset < 0)) throw new Error(`Unknown page position for ${name}.`)
  // ponytail: OFFSET paging for tables without a primary key is O(n²) on a huge one — give such a table a key if it grows.
  const rows = keyed
    ? await sql<{ r: string; k: string }>(
        `select to_jsonb(x)::text as r, ${keyExpr(t)} as k from ${qualified(t.name)} x
         where $1::text is null or ${keyExpr(t)} > $1::text collate "C" order by ${keyExpr(t)} limit $2`,
        [after, maxRows + 1]
      )
    : await sql<{ r: string; k: string }>(`select to_jsonb(x)::text as r, '' as k from ${qualified(t.name)} x order by ${keyExpr(t)} offset $1 limit $2`, [offset, maxRows + 1])
  const out: string[] = []
  let bytes = 0
  let last: string | null = null
  for (const row of rows.slice(0, maxRows)) {
    if (out.length && bytes + row.r.length > maxBytes) break
    out.push(row.r)
    bytes += row.r.length
    last = row.k
  }
  const more = out.length < rows.length
  return { table: name, rows: out, next: more ? (keyed ? last : String(offset + out.length)) : null }
}

/** Page limits: well under Vercel's 4.5 MB response cap even with JSON escaping. */
export const PAGE_ROWS = 2000
export const PAGE_BYTES = 1_500_000

/**
 * GET /api/erp/backup — Dev only (by name: account and system administration), checked here on the server, whatever
 * the browser shows. `part=manifest`, or `part=page&table=…&after=…`. Read-only; one transaction as the caller (RLS on).
 */
export async function handleSystemBackup(transact: Transact, identity: RequestIdentity, q: URLSearchParams, beginAs: (sql: Sql, identity: RequestIdentity) => Promise<void>, limits = { rows: PAGE_ROWS, bytes: PAGE_BYTES }) {
  if (identity.role !== "DEV") return { status: 403, body: JSON.stringify({ error: { message: "Only Dev can export a complete database backup." } }) }
  const part = q.get("part")
  if (part !== "manifest" && part !== "page") return { status: 400, body: JSON.stringify({ error: { message: "Unknown backup request." } }) }
  return transact(async (sql) => {
    // First statement of the transaction: one snapshot for everything this request reads, and nothing it could write.
    await sql(`set transaction isolation level repeatable read, read only`)
    await beginAs(sql, identity)
    if (part === "manifest") return { status: 200, body: JSON.stringify({ manifest: await settingsManifest(sql) }) }
    const table = q.get("table") ?? ""
    const page = await tablePage(sql, table, q.get("after"), limits.rows, limits.bytes)
    return { status: 200, body: JSON.stringify(page) }
  })
}
