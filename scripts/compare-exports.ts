/**
 * Compares the Expense data of two ERP export files (Settings → Data → Export JSON backup), e.g. a Dev export of the
 * shared database (Production) and an export of this browser after restoring it (owner, 2 Dec 2026):
 *
 *   npm run compare:exports -- <A.json> <B.json>
 *
 * Prints records and amounts per category, total expense, total payments, outstanding, vendor advances, allocated /
 * unallocated payments, broker-wise balances, missing links in each file, ids in only one file and records that differ.
 * Uses the ERP's own calculations (src/domain/expense-export.ts → domain/expenses.ts). Reads the files only; exit code
 * 0 = identical, 1 = differences, 2 = usage / unreadable file.
 */
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { compareExpenseExports, type ExpenseExport } from "../src/domain/expense-export"
import { formatINR } from "../src/lib/format"

function load(path: string): ExpenseExport {
  const raw = JSON.parse(readFileSync(path, "utf8")) as { format?: string; collections?: ExpenseExport } & ExpenseExport
  // The backup format ({ collections }) or the older flat export.
  return raw.format === "vishal-erp-backup" ? (raw.collections ?? {}) : raw
}

const [pa, pb] = process.argv.slice(2)
if (!pa || !pb) {
  console.error("Usage: npm run compare:exports -- <A.json> <B.json>")
  process.exit(2)
}
let a: ExpenseExport, b: ExpenseExport
try {
  a = load(pa)
  b = load(pb)
} catch (e) {
  console.error(`Can't read the files: ${e instanceof Error ? e.message : e}`)
  process.exit(2)
}

const r = compareExpenseExports(a, b)
const money = (label: string) => /amount|expense|payments$|outstanding|advances|on older bills/i.test(label) && !/^Records|^Payments (fully|partly|un)allocated|^Collection/.test(label)
const fmt = (label: string, n: number) => (money(label) ? formatINR(n) : n.toLocaleString("en-IN"))
const A = basename(pa)
const B = basename(pb)
const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length))
const lpad = (s: string, n: number) => (s.length >= n ? s : " ".repeat(n - s.length) + s)

console.log(`A = ${pa}\nB = ${pb}\n`)
console.log(`${pad("Figure", 48)} ${lpad("A", 20)} ${lpad("B", 20)}`)
for (const row of r.rows) console.log(`${pad(row.figure, 48)} ${lpad(fmt(row.figure, row.a), 20)} ${lpad(fmt(row.figure, row.b), 20)}${row.a === row.b ? "" : "   ≠"}`)

console.log(`\nBroker-wise (outstanding / advance)`)
for (const x of r.brokerRows) {
  const side = (v: typeof x.a) => (v ? `${formatINR(v.outstanding)} / ${formatINR(v.advance)}` : "—")
  console.log(`${pad(x.broker, 40)} ${lpad(side(x.a), 32)} ${lpad(side(x.b), 32)}${r.brokerSame(x) ? "" : "   ≠"}`)
}

for (const [side, name] of [["a", A], ["b", B]] as const) {
  const l = r.links[side]
  console.log(`\nLinks in ${name}: ${l.missing.length} missing, ${l.warnings.length} warning${l.warnings.length === 1 ? "" : "s"}`)
  for (const m of l.missing.slice(0, 50)) console.log(`  MISSING  ${m}`)
  for (const m of l.warnings.slice(0, 20)) console.log(`  warning  ${m}`)
}

console.log(`\nIds in one file only`)
for (const d of r.ids) {
  if (!d.onlyInA.length && !d.onlyInB.length) continue
  console.log(`  ${d.collection}: only in ${A}: ${d.onlyInA.length}${d.onlyInA.length ? ` (${d.onlyInA.slice(0, 20).join(", ")}${d.onlyInA.length > 20 ? " …" : ""})` : ""}; only in ${B}: ${d.onlyInB.length}${d.onlyInB.length ? ` (${d.onlyInB.slice(0, 20).join(", ")}${d.onlyInB.length > 20 ? " …" : ""})` : ""}`)
}
console.log(`\nRecords in both files that differ`)
for (const d of r.changed) if (d.ids.length) console.log(`  ${d.collection}: ${d.ids.length} (${d.ids.slice(0, 20).join(", ")}${d.ids.length > 20 ? " …" : ""})`)

console.log(r.same ? "\nRESULT: identical Expense data." : "\nRESULT: DIFFERENCES found (see ≠ and the lists above).")
process.exit(r.same ? 0 : 1)
