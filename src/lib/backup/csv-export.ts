/**
 * Settings → Data → Export Complete Database (CSV) (Dev, owner 4 Dec 2026): every application table as one CSV file,
 * all in one ZIP with a manifest. The rows are exactly those of the complete JSON backup — the same Dev-only endpoint,
 * the same automatic table discovery, every table checked against the manifest's count and checksum
 * (fetchVerifiedTables) — so nothing is mock data, a summary or a hand-kept table list. CSV writing follows the app's
 * CSV convention (src/lib/csv.ts, the Reports exports: RFC 4180 quoting, plain values, "\n" line ends), plus what a
 * database copy needs: NULL vs empty text, a UTF-8 byte-order mark, and the database's own column names as headers.
 *
 * Values are the database's own JSON text, never parsed into JavaScript numbers: a numeric keeps every digit, a bigint
 * every digit, a float the shortest exact form PostgreSQL prints.
 */
import { csvField } from "@/lib/csv"
import type { BackupManifest } from "@/lib/server/backup/system-backup"
import { fetchVerifiedTables, type FetchBackupPart } from "./assemble-system-backup"
import { zipStored } from "./zip"

/** How the files are written — also in _README.txt and _manifest.json, so a reader never has to guess. */
export const CSV_CONVENTIONS = {
  encoding: "UTF-8 with a byte-order mark (so Excel shows non-English text correctly); one header row; every record ends with a line feed",
  header: "the database's own column names, in the table's column order",
  null: "an empty, unquoted field",
  empty_text: 'an empty, quoted field ("")',
  quoting: 'a field holding a comma, a double quote or a line break is quoted, with quotes doubled (RFC 4180)',
  numbers: "exactly as stored — every digit of a numeric or bigint; NaN / Infinity as text; never rounded or reformatted",
  dates: "date: YYYY-MM-DD; timestamp with time zone: ISO 8601 in UTC (e.g. 2026-11-03T04:30:00.123456+00:00)",
  booleans: "true / false",
  arrays_and_json: "JSON text (arrays, jsonb objects)",
  binary: "bytea as hexadecimal text (\\x…)",
  restore: "CSV is for reading and analysis; restore uses the complete JSON backup",
} as const

const META = ["_README.txt", "_manifest.csv", "_columns.csv", "_manifest.json"]

/**
 * A row's JSON text (to_jsonb, one object) → each top-level key and its value's exact source text. A hand-written scan
 * so numbers are never parsed (JSON.parse would round big ones).
 */
export function rowFields(json: string): Map<string, string> {
  const out = new Map<string, string>()
  let i = 0
  const fail = (): never => {
    throw new Error("A row isn't valid JSON. Nothing was saved.")
  }
  const ws = () => {
    while (i < json.length && " \t\n\r".includes(json[i])) i++
  }
  const skipString = () => {
    i++
    while (i < json.length && json[i] !== '"') i += json[i] === "\\" ? 2 : 1
    if (i >= json.length) fail()
    i++
  }
  const skipValue = () => {
    if (json[i] === '"') return skipString()
    if (json[i] === "{" || json[i] === "[") {
      let depth = 0
      do {
        if (i >= json.length) fail()
        if (json[i] === '"') {
          skipString()
          continue
        }
        if (json[i] === "{" || json[i] === "[") depth++
        else if (json[i] === "}" || json[i] === "]") depth--
        i++
      } while (depth > 0)
      return
    }
    const start = i
    while (i < json.length && !",}] \t\n\r".includes(json[i])) i++
    if (i === start) fail()
  }
  ws()
  if (json[i] !== "{") fail()
  i++
  ws()
  if (json[i] === "}") return out
  for (;;) {
    ws()
    if (json[i] !== '"') fail()
    const k = i
    skipString()
    const key = JSON.parse(json.slice(k, i)) as string
    ws()
    if (json[i] !== ":") fail()
    i++
    ws()
    const v = i
    skipValue()
    out.set(key, json.slice(v, i))
    ws()
    if (json[i] === ",") {
      i++
      continue
    }
    if (json[i] === "}") break
    fail()
  }
  return out
}

/** A value's JSON source → its CSV text (null = NULL): strings unescaped; numbers, booleans, arrays and objects verbatim. */
export const cellOf = (raw: string): string | null => (raw === "null" ? null : raw[0] === '"' ? (JSON.parse(raw) as string) : raw)

/** One record: NULL → empty and unquoted; empty text → "" (quoted), so the two stay different. */
export const csvRecord = (cells: (string | null)[]) => `${cells.map((c) => (c === null ? "" : c === "" ? '""' : csvField(c))).join(",")}\n`

export interface CsvExport {
  zip: Uint8Array<ArrayBuffer>[]
  files: string[]
  tables: number
  rows: number
  manifest: BackupManifest
}

export async function assembleCsvExport(fetchPart: FetchBackupPart, onProgress?: (done: number, total: number, table: string) => void): Promise<CsvExport> {
  const { manifest, tables } = await fetchVerifiedTables(fetchPart, onProgress)
  const enc = new TextEncoder()
  const BOM = "﻿"
  const used = new Set(META)
  const fileOf: Record<string, string> = {}
  const tableFiles: { name: string; data: Uint8Array }[] = []
  const tablesCsv = [csvRecord(["Schema", "Table", "File", "Rows", "Columns", "Primary key", "Status"])]
  const columnsCsv = [csvRecord(["Schema", "Table", "Position", "Column", "Type", "Not null", "Generated", "Identity"])]
  let rows = 0
  for (const { table, rows: json } of tables) {
    const cov = manifest.coverage.find((c) => c.table === table)
    if (!cov) throw new Error(`${table}: not in the manifest. Nothing was saved.`)
    const names = cov.columns.map((c) => c.name)
    const lines = [csvRecord(names)]
    for (const r of json) {
      const fields = rowFields(r)
      if (fields.size !== names.length || names.some((n) => !fields.has(n))) throw new Error(`${table}: a row's columns don't match the manifest's. Nothing was saved.`)
      lines.push(csvRecord(names.map((n) => cellOf(fields.get(n)!))))
    }
    if (lines.length - 1 !== manifest.row_counts[table]) throw new Error(`${table}: ${lines.length - 1} CSV rows for ${manifest.row_counts[table]} in the database. Nothing was saved.`)
    // schema.table — any character a file name can't safely hold becomes "_"; a clash (after that) gets a number.
    const base = table.replace(/[^A-Za-z0-9_.-]/g, "_")
    let file = `${base}.csv`
    for (let n = 2; used.has(file); n++) file = `${base}-${n}.csv`
    used.add(file)
    fileOf[table] = file
    tableFiles.push({ name: file, data: enc.encode(BOM + lines.join("")) })
    rows += json.length
    tablesCsv.push(csvRecord([cov.schema, table.slice(cov.schema.length + 1), file, String(json.length), String(names.length), cov.primary_key.join(" + "), `exported — ${json.length} rows, count and checksum verified against the database`]))
    cov.columns.forEach((c, i) => columnsCsv.push(csvRecord([cov.schema, table.slice(cov.schema.length + 1), String(i + 1), c.name, c.type, String(c.not_null), String(c.generated), String(c.identity)])))
  }
  const readme = [
    "Vishal Transport ERP — complete database export (CSV)",
    `Exported at ${manifest.exported_at} (UTC) from one database snapshot. Schema version ${manifest.schema_version}.`,
    `${tables.length} application tables (discovered automatically — every schema except PostgreSQL's and the Supabase platform's), ${rows} rows: every row and every column, archived and historical records included.`,
    "",
    "Files: one <schema>.<table>.csv per table; _manifest.csv (every table: file, rows, columns, primary key, status); _columns.csv (every column and its database type); _manifest.json (the complete backup manifest: checksums, skipped schemas, Storage file list).",
    "Not included: Supabase Auth (sign-in identities and tokens), Storage file contents (listed in _manifest.json), schema objects — see docs/DATABASE_BACKUP_AND_RESTORE.md.",
    "",
    ...Object.entries(CSV_CONVENTIONS).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`),
    "",
  ].join("\n")
  const files = [
    { name: "_README.txt", data: enc.encode(BOM + readme) },
    { name: "_manifest.csv", data: enc.encode(BOM + tablesCsv.join("")) },
    { name: "_columns.csv", data: enc.encode(BOM + columnsCsv.join("")) },
    { name: "_manifest.json", data: enc.encode(JSON.stringify({ ...manifest, csv: { files: fileOf, conventions: CSV_CONVENTIONS } }, null, 2)) },
    ...tableFiles,
  ]
  return { zip: zipStored(files, new Date(manifest.exported_at)), files: files.map((f) => f.name), tables: tables.length, rows, manifest }
}

export const csvExportFileName = (exportedAt: string) => `vishal-erp-complete-csv-${exportedAt.replace(/[:.]/g, "-").slice(0, 19)}.zip`
