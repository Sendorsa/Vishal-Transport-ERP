/**
 * Restores a `vishal-erp-system-backup` file (Settings → Data → Complete database backup, or
 * supabase/scripts/02-backup-business-data.sql) into a COMPATIBLE database — one built from supabase/migrations (or a
 * schema dump of the source) with the same schema_version. Tables and columns are whatever the file and the database
 * hold (discovered, never listed): a table or column on one side only is named and refused, never silently dropped. Used by scripts/restore-system-backup.ts (a LOCAL database only) and check:system-backup. Never
 * from the app: no user — Dev included — can restore through the ERP.
 *
 *   checkRestore()   the pre-restore report: format and version, the manifest against the tables and counts, duplicate
 *                    primary keys inside the file, the schema fingerprint, every table present in the target with the
 *                    same columns, the target's current rows (which a restore REPLACES), and whether the connection may
 *                    switch the database's safeguards off for the load (superuser).
 *   restoreSystemBackup()  one transaction: with triggers off (session_replication_role = replica — the audit, stock and
 *                    guard triggers would refuse historical rows; the restored audit trail is the original), every
 *                    backup table is emptied and reloaded with its original ids and values (generated columns recomputed,
 *                    identity columns kept, sequences moved past them), then every foreign key is CHECKED explicitly
 *                    (replica mode skipped them), every table's row count and checksum must equal the file's, and only
 *                    then COMMIT. Any failure rolls everything back. `dryRun` does all of it and rolls back.
 * Values never pass through JavaScript numbers: the file's text is parsed by PostgreSQL itself.
 */
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, discoverTables, qualified, schemaVersion, tableSummary, type BackupColumn, type BackupManifest, type BackupTable } from "./system-backup"
import type { Sql } from "@/lib/server/erp/tables"

export const RESTORE_CONFIRMATION = "REPLACE-ALL-APPLICATION-DATA"

export interface RestoreReport {
  ok: boolean
  errors: string[]
  warnings: string[]
  tables: { table: string; backupRows: number; targetRowsNow: number | null }[]
  restored?: { tables: number; rows: number }
}

type BackupDoc = BackupManifest & { tables: Record<string, unknown[]> }
/** Files this tool reads: 2 (current) and 1 (before discovery covered every schema: columns as names, "absent" entries). */
const READABLE_VERSIONS = [1, BACKUP_FORMAT_VERSION]
type AnyCoverage = { table: string; status: string; rows: number | null; columns: (string | BackupColumn)[]; primary_key: string[]; note?: string | null }

class DryRunRollback extends Error {}

/** The pre-restore validation report (nothing is changed). */
export async function checkRestore(sql: Sql, fileText: string): Promise<{ report: RestoreReport; doc: BackupDoc | null; targets: BackupTable[] }> {
  const report: RestoreReport = { ok: false, errors: [], warnings: [], tables: [] }
  let doc: BackupDoc
  try {
    doc = JSON.parse(fileText) as BackupDoc
  } catch (e) {
    report.errors.push(`The file isn't valid JSON (${(e as Error).message}) — e.g. a copy cut off by the SQL Editor.`)
    return { report, doc: null, targets: [] }
  }
  if (doc?.format !== BACKUP_FORMAT) report.errors.push(`Not a complete system backup (format ${JSON.stringify(doc?.format)}; expected ${BACKUP_FORMAT}).`)
  if (!READABLE_VERSIONS.includes(doc?.format_version)) report.errors.push(`Unsupported format_version ${JSON.stringify(doc?.format_version)} (this tool reads ${READABLE_VERSIONS.join(" and ")}).`)
  if (!doc || typeof doc.tables !== "object" || !Array.isArray(doc.coverage) || typeof doc.row_counts !== "object" || typeof doc.checksums !== "object") {
    report.errors.push("The file lacks tables, coverage, row_counts or checksums.")
    return { report, doc: null, targets: [] }
  }
  const coverage = doc.coverage as unknown as AnyCoverage[]
  const exported = coverage.filter((c) => c.status === "exported")
  const names = new Set(exported.map((c) => c.table))
  for (const c of coverage) if (c.status !== "exported" && !(c.status === "absent" && doc.format_version === 1)) report.errors.push(`${c.table}: unknown coverage status ${JSON.stringify(c.status)}.`)
  for (const t of Object.keys(doc.tables)) if (!names.has(t)) report.errors.push(`${t}: in tables but not in the coverage manifest.`)
  for (const c of exported) {
    const rows = doc.tables[c.table]
    if (!Array.isArray(rows)) report.errors.push(`${c.table}: listed as exported but its rows are missing.`)
    else if (rows.length !== c.rows || rows.length !== doc.row_counts[c.table]) report.errors.push(`${c.table}: ${rows.length} rows in the file, the manifest says ${c.rows} / ${doc.row_counts[c.table]}.`)
    if (typeof doc.checksums[c.table] !== "string") report.errors.push(`${c.table}: no checksum.`)
    // Duplicate primary keys inside the file (the restore would fail on them; say so first).
    if (Array.isArray(rows) && c.primary_key.length) {
      const seen = new Set<string>()
      for (const r of rows as Record<string, unknown>[]) {
        const k = JSON.stringify(c.primary_key.map((p) => r[p]))
        if (seen.has(k)) {
          report.errors.push(`${c.table}: duplicate primary key ${k} in the file.`)
          break
        }
        seen.add(k)
      }
    }
  }
  for (const c of coverage.filter((x) => x.status === "absent")) report.warnings.push(`${c.table}: absent on the source database (${c.note ?? "not exported"}) — nothing to restore.`)

  const targets = await discoverTables(sql)
  const byName = new Map(targets.map((t) => [t.name, t]))
  const target = await schemaVersion(sql)
  if (doc.schema_version !== target) report.errors.push(`Schema mismatch: the backup is ${doc.schema_version}, this database is ${target}. Restore into a database built from the same migrations.`)
  // Table by table, column by column — nothing in the file may be silently discarded, nothing here silently left stale.
  for (const c of exported) {
    const t = byName.get(c.table)
    if (!t) {
      report.errors.push(`${c.table}: in the backup (${c.rows} rows) but not in this database — its rows would be lost. Build the target from the same migrations (or a schema dump of the source) first.`)
      report.tables.push({ table: c.table, backupRows: c.rows ?? 0, targetRowsNow: null })
      continue
    }
    const backupCols = c.columns.map((x) => (typeof x === "string" ? { name: x } : x)) as Partial<BackupColumn>[]
    const here = new Map(t.columns.map((x) => [x.name, x]))
    const missing = backupCols.filter((x) => !here.has(x.name!)).map((x) => x.name)
    const extra = t.columns.filter((x) => !backupCols.some((b) => b.name === x.name)).map((x) => x.name)
    if (missing.length) report.errors.push(`${c.table}: column(s) ${missing.join(", ")} are in the backup but not in this database — their values would be lost.`)
    if (extra.length) report.errors.push(`${c.table}: column(s) ${extra.join(", ")} are in this database but not in the backup — the backup comes from another schema.`)
    for (const b of backupCols) {
      const h = here.get(b.name!)
      if (h && b.type !== undefined && b.type !== h.type) report.errors.push(`${c.table}.${b.name}: type ${b.type} in the backup, ${h.type} in this database.`)
    }
    const [now] = await sql<{ n: number | string }>(`select count(*) as n from ${qualified(c.table)}`)
    report.tables.push({ table: c.table, backupRows: c.rows ?? 0, targetRowsNow: Number(now.n) })
    if (Number(now.n) > 0) report.warnings.push(`${c.table}: its ${now.n} current row(s) will be REPLACED by the backup's ${c.rows}.`)
  }
  for (const t of targets)
    if (!names.has(t.name) && !coverage.some((c) => c.table === t.name))
      report.errors.push(`${t.name}: in this database but not in the backup — the backup comes from another schema (this table would keep its current rows).`)
  const [su] = await sql<{ ok: boolean }>(`select coalesce((select rolsuper from pg_catalog.pg_roles where rolname = current_user), false) as ok`)
  if (!su.ok) report.errors.push("This connection can't switch the database's triggers off for the load (it needs a superuser — a local database's postgres).")
  report.ok = report.errors.length === 0
  return { report, doc: report.ok ? doc : null, targets }
}

/**
 * Restores the file into the connected database inside the caller's transaction (`sql` must be a transaction). Throws
 * — so the caller rolls back — on any problem. `confirm` must be RESTORE_CONFIRMATION (the target's data is replaced).
 */
export async function restoreSystemBackup(sql: Sql, fileText: string, opts: { confirm: string; dryRun?: boolean }): Promise<RestoreReport> {
  if (opts.confirm !== RESTORE_CONFIRMATION) throw new Error(`Restore refused: confirm with "${RESTORE_CONFIRMATION}" (every application table of the target is replaced).`)
  const { report, doc, targets } = await checkRestore(sql, fileText)
  if (!report.ok || !doc) throw Object.assign(new Error(`Restore refused:\n- ${report.errors.join("\n- ")}`), { report })
  const byName = new Map(targets.map((t) => [t.name, t]))
  const exported = doc.coverage.filter((c) => c.status === "exported")
  await sql(`select set_config('timezone', 'UTC', true)`)
  await sql(`create temp table vt_restore_doc (doc jsonb) on commit drop`)
  // (The load is also checked: every table's restored count and checksum must equal the file's — see below.)
  // Sent as TEXT, parsed by PostgreSQL (exact values). As a jsonb parameter, the production driver (postgres.js) would
  // JSON-encode the string itself — the whole file would arrive as one JSON string (found by the end-to-end CLI run).
  await sql(`insert into vt_restore_doc values ($1::text::jsonb)`, [fileText])
  const [arrived] = await sql<{ ok: boolean }>(`select jsonb_typeof(doc) = 'object' and doc ->> 'format' = $1::text as ok from vt_restore_doc`, [BACKUP_FORMAT])
  if (!arrived?.ok) throw new Error("Restore failed — the file didn't reach the database as a backup object. Nothing was changed.")
  await sql(`select set_config('session_replication_role', 'replica', true)`) // triggers (audit, guards, stock, foreign keys) off for the load
  for (const c of [...exported].reverse()) await sql(`delete from ${qualified(c.table)}`)
  let rows = 0
  for (const c of exported) {
    const t = byName.get(c.table)!
    const cols = t.columns.filter((x) => !x.generated)
    const list = cols.map((x) => `"${x.name.replace(/"/g, '""')}"`).join(", ")
    const identity = cols.some((x) => x.identity) ? " overriding system value" : ""
    await sql(`insert into ${qualified(c.table)} (${list})${identity} select ${list} from jsonb_populate_recordset(null::${qualified(c.table)}, (select doc -> 'tables' -> $1::text from vt_restore_doc))`, [c.table])
    rows += c.rows ?? 0
    for (const x of cols.filter((y) => y.identity))
      await sql(`select setval(pg_get_serial_sequence($1, $2), coalesce((select max("${x.name.replace(/"/g, '""')}") from ${qualified(c.table)}), 0) + 1, false)`, [qualified(c.table), x.name])
  }
  await sql(`select set_config('session_replication_role', 'origin', true)`)
  // Every row back, byte for byte (counts and checksums over every column).
  const wrong: string[] = []
  for (const c of exported) {
    const s = await tableSummary(sql, byName.get(c.table)!)
    if (s.rows !== c.rows || s.checksum !== doc.checksums[c.table]) wrong.push(`${c.table} (${s.rows} rows, checksum ${s.checksum === doc.checksums[c.table] ? "ok" : "differs"})`)
  }
  if (wrong.length) throw new Error(`Restore failed — rolled back: restored data differs from the file in ${wrong.join(", ")}.`)
  // Foreign keys were not enforced during the load: check every one now (into any table, auth.users included).
  const fks = await sql<{ name: string; child: string; parent: string; cols: string; refcols: string }>(
    `select con.conname as name, con.conrelid::regclass::text as child, con.confrelid::regclass::text as parent,
       (select string_agg(format('c.%I', a.attname), ',' order by k.i) from unnest(con.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n) as cols,
       (select string_agg(format('p.%I', a.attname), ',' order by k.i) from unnest(con.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n) as refcols
     from pg_constraint con join pg_class rc on rc.oid = con.conrelid join pg_namespace n on n.oid = rc.relnamespace
     where con.contype = 'f' and n.nspname = any ($1::text[])`,
    [[...new Set(exported.map((c) => c.table.split(".")[0]))]]
  )
  const broken: string[] = []
  for (const fk of fks) {
    const childCols = fk.cols.split(",")
    const [r] = await sql<{ n: number | string }>(
      `select count(*) as n from ${fk.child} c where ${childCols.map((x) => `${x} is not null`).join(" and ")}
       and not exists (select 1 from ${fk.parent} p where (${fk.refcols}) = (${fk.cols}))`
    )
    if (Number(r.n) > 0) broken.push(`${fk.child} → ${fk.parent} (${fk.name}): ${r.n} row(s) point at nothing${fk.parent === "auth.users" ? " — restore Supabase Auth (auth.users) first" : ""}`)
  }
  if (broken.length) throw new Error(`Restore failed — rolled back: ${broken.join("; ")}.`)
  report.restored = { tables: exported.length, rows }
  if (opts.dryRun) throw Object.assign(new DryRunRollback("Dry run: everything checked, rolled back."), { report })
  return report
}

export const isDryRunRollback = (e: unknown): e is DryRunRollback & { report: RestoreReport } => e instanceof DryRunRollback

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"])
const isLocalHost = (h: string) => LOCAL_HOSTS.has(h.toLowerCase()) || h.startsWith("/")

/** Where the restore tool connects — taken ONLY from a validated URL and passed to the driver explicitly. */
export interface LocalTarget {
  host: string
  port: number
  database: string
  username: string
  password: string
  /** A Unix socket (host is a directory): the driver's own convention, <dir>/.s.PGSQL.<port>. */
  path?: string
}

/**
 * The restore tool connects to a LOCAL database only — never Production (review fix H3, 3 Dec 2026). Mirrors how the
 * postgres driver reads a URL (its parseUrl: the host is the text between "://" (after any "user:pass@") and the first
 * "/" or "?", percent-decoded; several hosts are comma-separated; with no host it falls back to PGHOST): requires ONE
 * explicit host that is localhost, 127.0.0.1, ::1 or a Unix-socket directory; refuses `host` / `hostaddr` / `service`
 * query parameters and a non-local PGHOST / PGHOSTADDR / PGSERVICE in the environment. The CLI then connects with the
 * returned pieces — never the raw URL — so what was checked is exactly what is used.
 * LIMIT: a "localhost" port can be an SSH tunnel to another server; no hostname check can tell. assertLocalServer asks
 * the server itself after connecting (loopback, a socket, or a local Docker / Podman container), and the restore needs
 * a superuser (Supabase's hosted postgres is not one) — but a tunnel to another machine's own localhost (or to a
 * container there) can't be told from a local server. Never run this with such a tunnel open.
 */
export function assertLocalDatabase(url: string, env: Record<string, string | undefined> = process.env): LocalTarget {
  const refuse = (why: string): never => {
    throw new Error(`Restore refused: ${why}. This tool restores only into a local, disposable database — never Production.`)
  }
  const m = /^(postgres|postgresql):\/\/(.*)$/i.exec(url.trim())
  if (!m) return refuse("not a postgres:// URL")
  const authority = m[2].split(/[?/]/)[0]
  const at = authority.lastIndexOf("@")
  const rawHost = decodeURIComponent(authority.slice(at + 1))
  if (rawHost.includes(",")) return refuse("several hosts in the URL")
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(rawHost)
  const host = v6 ? v6[1] : rawHost.replace(/:\d+$/, "")
  const portText = v6 ? v6[2] : /:(\d+)$/.exec(rawHost)?.[1]
  if (!host) return refuse("the URL has no hostname (the driver would then use PGHOST) — give one explicitly, e.g. 127.0.0.1")
  if (!isLocalHost(host)) return refuse(`${host} is not a local database`)
  let parsed: URL
  try {
    parsed = new URL(url.trim().replace(authority, (at >= 0 ? authority.slice(0, at + 1) : "") + "localhost")) // user, password, path, query
  } catch {
    return refuse("the URL can't be read")
  }
  for (const key of ["host", "hostaddr", "service"]) if (parsed.searchParams.has(key)) refuse(`the URL sets "${key}" in its query, which could point the connection elsewhere`)
  for (const key of ["PGHOST", "PGHOSTADDR", "PGSERVICE"]) {
    const v = env[key]
    if (v && !(key !== "PGSERVICE" && v.split(",").every(isLocalHost))) refuse(`${key}=${v} is set in the environment — unset it`)
  }
  const port = Number(portText ?? 5432)
  return {
    host,
    port,
    database: decodeURIComponent(parsed.pathname.slice(1)) || decodeURIComponent(parsed.username) || "postgres",
    username: decodeURIComponent(parsed.username) || "postgres",
    password: decodeURIComponent(parsed.password),
    ...(host.startsWith("/") ? { path: `${host}/.s.PGSQL.${port}` } : {}),
  }
}

/**
 * After connecting: the server's own view of the connection (assertLocalDatabase already pinned the client to this
 * computer's loopback or a Unix socket, so this only matters when a local port is FORWARDED somewhere). Accepted:
 * - a Unix socket (no address) or a loopback address — a server on this computer;
 * - a Docker / Podman port mapping (e.g. `supabase start`): the server sees its container's private bridge address, so
 *   that is accepted only when BOTH the address is private (10/8, 172.16/12, 192.168/16, fc00::/7) AND the server
 *   proves it runs in a container (/.dockerenv or /run/.containerenv exists — pg_stat_file, which needs the superuser
 *   the restore requires anyway). A private address without that proof — e.g. `ssh -L` / `kubectl port-forward` to
 *   another machine's network address — and any public address are refused.
 * LIMIT: a tunnel to another machine's own loopback, or to a container on another machine, still looks local; no check
 * here can tell (see assertLocalDatabase). Never run the restore with such a tunnel open.
 */
export async function assertLocalServer(sql: Sql) {
  const [r] = await sql<{ addr: string | null; loopback: boolean; private: boolean }>(
    `select host(inet_server_addr()) as addr,
       coalesce(inet_server_addr() <<= any ('{127.0.0.0/8,::1/128,::ffff:127.0.0.0/104}'::inet[]), false) as loopback,
       coalesce(inet_server_addr() <<= any ('{10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7}'::inet[]), false) as private`
  )
  if (r.addr === null || r.loopback) return // a socket, or a server on this computer
  const refuse = (why: string): never => {
    throw new Error(`Restore refused: the server says this connection arrived at ${r.addr}, not this computer's loopback — ${why}. Nothing was changed.`)
  }
  if (!r.private) refuse("a public address: a tunnel to another machine")
  let container = false
  try {
    const [c] = await sql<{ yes: boolean }>(`select pg_stat_file('/.dockerenv', true) is not null or pg_stat_file('/run/.containerenv', true) is not null as yes`)
    container = c.yes === true
  } catch {
    refuse("a forwarded port, and this account can't let the server prove it runs in a local container")
  }
  if (!container) refuse("a forwarded port to another machine's network (a tunnel), not a local Docker / Podman container")
}
