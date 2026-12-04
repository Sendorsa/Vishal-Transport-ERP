/**
 * Settings → Data → Complete database backup (Dev): builds the `vishal-erp-system-backup` JSON file in the browser from
 * GET /api/erp/backup — the manifest, then every table page by page. Every row is kept as the database's own JSON text
 * (never parsed and re-encoded), so values stay exact.
 *
 * Consistency (review fix H2, 3 Dec 2026): the manifest is ONE database snapshot (its request runs REPEATABLE READ). The
 * pages are separate requests — they do NOT share that snapshot. So each table's received rows are checked against the
 * manifest's checksum for that table, with the manifest's own algorithm: md5 of the table's rows as PostgreSQL prints
 * the JSON array of them — `[` + the rows' JSON text joined by `, ` + `]` (jsonb_agg(...)::text). Equal checksums mean
 * the table in the file is exactly the table at the manifest's snapshot; every table passing means the whole file is
 * that one snapshot. Any difference (a row added, removed or changed after the manifest — even changed and changed
 * back), a wrong count, a page making no progress, or invalid JSON aborts: no file is offered.
 */
import type { BackupManifest } from "@/lib/server/backup/system-backup"
import { md5Hex } from "./md5"

/** One GET /api/erp/backup call (its query parameters) → its JSON body; throws the server's message on failure. */
export type FetchBackupPart = (params: Record<string, string>) => Promise<unknown>

export interface AssembledBackup {
  text: string
  tables: number
  rows: number
  manifest: BackupManifest
}

const FORMAT = "vishal-erp-system-backup"
const FORMAT_VERSION = 2 // = BACKUP_FORMAT_VERSION (server code isn't imported into the browser bundle; check:system-backup pins it)

/** The manifest's checksum of a table, from its rows' JSON text: md5(jsonb_agg(row order by key)::text). */
export const tableChecksum = (rows: string[]) => md5Hex(`[${rows.join(", ")}]`)

/** A table's rows as the database's own JSON text, in backup order — count and checksum already checked against the manifest. */
export interface VerifiedTable {
  table: string
  rows: string[]
}

/**
 * The manifest, then every table page by page, each table checked against the manifest's count and checksum (see above).
 * Shared by the JSON backup and the CSV export, so both hold exactly the same verified rows. Throws, naming the table,
 * on any difference.
 */
export async function fetchVerifiedTables(fetchPart: FetchBackupPart, onProgress?: (done: number, total: number, table: string) => void): Promise<{ manifest: BackupManifest; tables: VerifiedTable[] }> {
  const manifest = ((await fetchPart({ part: "manifest" })) as { manifest: BackupManifest }).manifest
  if (manifest?.format !== FORMAT || manifest.format_version !== FORMAT_VERSION) throw new Error("The server's backup isn't the expected format. Nothing was saved.")
  const exported = manifest.coverage.filter((c) => c.status === "exported").map((c) => c.table)
  const tables: VerifiedTable[] = []
  for (const [i, table] of exported.entries()) {
    onProgress?.(i, exported.length, table)
    const mine: string[] = []
    let after: string | null = null
    for (;;) {
      const page = (await fetchPart({ part: "page", table, ...(after === null ? {} : { after }) })) as { table: string; rows: string[]; next: string | null }
      if (page.table !== table || !Array.isArray(page.rows)) throw new Error(`${table}: an unexpected page arrived. Nothing was saved.`)
      mine.push(...page.rows)
      if (page.next === null) break
      if (page.next === after || !page.rows.length) throw new Error(`${table}: paging made no progress. Nothing was saved.`)
      after = page.next
    }
    if (mine.length !== manifest.row_counts[table]) throw new Error(`${table}: received ${mine.length} of ${manifest.row_counts[table]} rows — the data changed during the export. Nothing was saved; export again.`)
    if (tableChecksum(mine) !== manifest.checksums[table])
      throw new Error(`${table}: the rows received don't match the manifest's checksum — the data changed during the export. Nothing was saved; export again.`)
    tables.push({ table, rows: mine })
  }
  onProgress?.(exported.length, exported.length, "")
  return { manifest, tables }
}

export async function assembleSystemBackup(fetchPart: FetchBackupPart, onProgress?: (done: number, total: number, table: string) => void): Promise<AssembledBackup> {
  const { manifest, tables } = await fetchVerifiedTables(fetchPart, onProgress)
  const exported = tables.map((t) => t.table)
  const parts = tables.map((t) => `${JSON.stringify(t.table)}:[${t.rows.join(",")}]`)
  const rows = tables.reduce((n, t) => n + t.rows.length, 0)
  const header = JSON.stringify(manifest)
  const text = `${header.slice(0, -1)},"tables":{${parts.join(",")}}}`
  // The file must be valid JSON holding exactly the declared tables and rows.
  const parsed = JSON.parse(text) as { tables: Record<string, unknown[]> }
  for (const table of exported) {
    if (!Array.isArray(parsed.tables[table]) || parsed.tables[table].length !== manifest.row_counts[table]) throw new Error(`${table}: the file's rows don't match the manifest. Nothing was saved.`)
  }
  if (Object.keys(parsed.tables).length !== exported.length) throw new Error("The file holds tables the manifest doesn't list. Nothing was saved.")
  return { text, tables: exported.length, rows, manifest }
}

export const backupFileName = (exportedAt: string) => `vishal-erp-complete-backup-${exportedAt.replace(/[:.]/g, "-").slice(0, 19)}.json`
