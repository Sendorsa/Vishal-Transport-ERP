/**
 * Finance → EMI (owner, 5 Dec 2026):  npm run check:emi
 * The real API on an in-memory browser store, with a clock this check moves (India dates). The real workbook
 * (Data/EMI Data/VISHAL TRANSPORT EMI DETAILS.xlsx, read only) and small synthetic workbooks built here.
 *   1  only the "Pvt ltd loan" sheet           2  never VTT Loan, never a column past N      3  TOTAL rows, headers, blanks skipped
 *   4  shared account numbers: one loan / row  5  monthly due dates (31 → short months)      6  ₹9,000 / ₹4,000 / 3 EMIs
 *   7  the final partial ₹1,000                8  completion                                9  several loans due the same day
 *   10 overdue months each processed           11 reopening: no duplicate                  12 refresh: no duplicate
 *   13 two tabs (concurrent runs; a stale tab) 14 notifications created and persisted      15 read / unread, never deleted
 *   16 Dev only — the Owner too is refused (API, nav, page gate, Audit Log, server method list)                          17 invalid / missing balances (column O blank / not a number / negative → flagged, never substituted)
 *   18 corrections and adjustments, with their audit history; processed deductions never change
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { storage, setRole } from "./test-browser"

let NOW = new Date("2026-12-04T23:30:00.000Z").getTime() // 5 Dec 2026, 05:00 IST
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length) super(...(args as [string]))
    else super(NOW)
  }
  static now() {
    return NOW
  }
}
globalThis.Date = FixedDate as DateConstructor
/** Moves the clock to 06:00 IST on an India date. */
const at = (day: string) => void (NOW = new RealDate(`${day}T00:30:00.000Z`).getTime())

const WORKBOOK = fileURLToPath(new URL("../../../../Data/EMI Data/VISHAL TRANSPORT EMI DETAILS.xlsx", import.meta.url))

async function main() {
  const { api } = await import("./index")
  const emi = await import("@/domain/emi")
  const { readSheet } = await import("@/lib/xlsx")
  const { zipStored } = await import("@/lib/backup/zip")
  const { forgetCached, readCollection, writeCollection, COLLECTION_KEYS } = await import("@/lib/storage/local-store")
  const { todayISO, round2 } = await import("@/lib/format")
  const { can, RESOURCES } = await import("@/lib/permissions")
  const { navFor, mobileTabs } = await import("@/components/layout/nav")
  const { unreleasedPageAllowed } = await import("@/lib/auth/gate")
  const EMI = ["emi_loans", "emi_deductions", "emi_adjustments", "emi_notifications"] as const
  const reset = () => EMI.forEach((k) => writeCollection(k, []))
  const all = () => {
    forgetCached([...EMI]) // as a reopened tab: straight from storage
    return { loans: readCollection("emi_loans"), deductions: readCollection("emi_deductions"), adjustments: readCollection("emi_adjustments"), notifications: readCollection("emi_notifications") }
  }
  const stateOf = (loanId: string) => {
    const d = all()
    return emi.loanState(d.loans.find((l) => l.id === loanId)!, d.deductions.filter((x) => x.loanId === loanId), d.adjustments.filter((x) => x.loanId === loanId))
  }
  setRole("DEV") // EMI is Dev's only (owner, 5 Dec 2026)

  /* ============================================================== 1–4 the real workbook */
  at("2026-12-05")
  const bytes = new Uint8Array(readFileSync(WORKBOOK))
  const plan0 = await api.emiLoans.importPlan(bytes, "VISHAL TRANSPORT EMI DETAILS.xlsx", null)
  assert.deepEqual(plan0.sheets, ["Pvt ltd loan", "VTT Loan"], "the workbook has both sheets…")
  assert.equal(plan0.sheet, "Pvt ltd loan", "…only Pvt ltd loan is read")
  assert.ok(plan0.rows.every((r) => !r.source || r.source.sheet === "Pvt ltd loan"))
  const vtt = await readSheet(bytes, "VTT Loan", "O")
  const vttAccounts = new Set([...vtt.rows.values()].map((r) => r.get("D")?.raw).filter(Boolean))
  assert.ok(vttAccounts.size > 0 && !plan0.rows.some((r) => r.source && vttAccounts.has(r.source.cells.D?.value ?? "")) , "no VTT Loan row is in the preview")
  const wide = await readSheet(bytes, "Pvt ltd loan", "AC")
  const beyond = [...wide.rows.values()].flatMap((r) => [...r.keys()]).filter((c) => c.length > 1 || c > "O")
  assert.ok(beyond.length > 0, "the sheet does have cells past column O…")
  assert.ok(plan0.rows.every((r) => !r.source || Object.keys(r.source.cells).every((c) => c.length === 1 && c <= "O")), "…none is read or kept (columns A–O only)")
  assert.deepEqual([plan0.counts.ACTIVE, plan0.counts.NEEDS_DETAILS, plan0.counts.COMPLETED, plan0.counts.INVALID, plan0.counts.toImport], [171, 2, 1, 0, 174], "174 loans: 171 active, SL 79 and 109 need details (no START DATE), SL 108 completed (0 × ₹0)")
  assert.deepEqual(plan0.rows.filter((r) => r.outcome === "NEEDS_DETAILS").map((r) => r.serialNo), [79, 109])
  assert.deepEqual(plan0.rows.filter((r) => r.outcome === "COMPLETED").map((r) => r.serialNo), [108])
  const totals = plan0.rows.filter((r) => r.outcome === "SKIPPED" && r.reasons[0].startsWith("TOTAL row"))
  assert.deepEqual(totals.map((r) => r.row), [43, 77, 92, 120, 150, 163, 169, 193], "the 8 TOTAL rows are skipped, each with its formula")
  assert.match(totals[0].reasons[0], /=SUM\(L5:L42\) = 3317200/)
  assert.deepEqual(plan0.rows.filter((r) => r.outcome === "SKIPPED").map((r) => r.row), [1, 2, 4, 43, 77, 78, 92, 120, 150, 163, 169, 193, 199, 314, 343], "also skipped: blank text (rows 1, 314, 343), the title (2), the headers (4), column-O-only rows 78 (=L78*K78) and 199 (=161*3500000)")
  assert.deepEqual([plan0.totals.monthlyDebits, plan0.totals.grandTotal], [13592943, 13592943], "Σ AMOUNT of the 174 loans = the sheet's GRAND TOTAL")
  assert.deepEqual(
    plan0.sharedAccounts.map((s) => [s.account, s.rows.length]),
    [["8066TL0100000554", 4], ["V011800247", 5], ["V011800248", 5], ["V011800249", 3], ["V011800250", 2], ["V011800226", 5], ["V011800227", 5]],
    "7 account numbers on several rows — flagged, each row its own loan"
  )
  const r16 = plan0.rows.find((r) => r.row === 16)!
  assert.deepEqual([r16.source!.loanAccountNo, r16.source!.debitAccount, r16.source!.startDate, r16.source!.cells.L], ["25720600014309", "25720400004367", "2025-07-01", { value: "112549", formula: "=112549" }], "14-digit account numbers keep every digit; dates and formulas as stored")
  assert.equal(plan0.rows.find((r) => r.row === 42)!.source!.cells.L.formula, "=118932+3216", "original Excel values kept (formula and value)")
  assert.ok(plan0.rows.filter((r) => r.terms).every((r) => r.terms!.firstDueDate === null), "no counts date chosen: no due date worked out")

  // The counts' date chosen (7 Dec 2026): next due dates and the END DATE cross-check.
  const plan = await api.emiLoans.importPlan(bytes, "VISHAL TRANSPORT EMI DETAILS.xlsx", "2026-12-07")
  const firstDue = (row: number) => plan.rows.find((r) => r.row === row)!.terms!.firstDueDate
  assert.deepEqual([firstDue(5), firstDue(45), firstDue(79), firstDue(94), firstDue(171)], ["2027-01-01", "2027-01-05", "2027-01-07", "2026-12-10", "2026-12-25"], "first EMI = the first debit day after 7 Dec 2026")
  assert.equal(plan.rows.filter((r) => r.warnings.some((w) => w.startsWith("END DATE"))).length, 26, "26 END DATEs disagree with the counts — flagged, not changed")
  assert.equal(plan.rows.reduce((t, r) => t + r.dueNow, 0), 0, "nothing is due on 5 Dec 2026 with counts as of 7 Dec")
  // Column O is the initial balance, as stored — for every loan; F (financed) stays separate; K and L as their own fields.
  const loans0 = plan.rows.filter((r) => r.terms)
  for (const r of loans0) {
    assert.equal(r.terms!.initialBalance, Number(r.source!.cells.O.value), `row ${r.row}: initial balance = column O (${r.source!.cells.O.value})`)
    assert.equal(r.source!.remainingBalance, r.terms!.initialBalance, `row ${r.row}: column O kept on the source row`)
    assert.deepEqual([r.terms!.emiCount, r.terms!.monthlyDebit], [r.source!.pendingEmi, r.source!.amount], `row ${r.row}: K = the EMI count, L = the monthly debit`)
  }
  // (In this workbook O is the formula =L×K — written out on the first cell of each run, shared by the rest: its stored value is used, never recalculated.)
  assert.ok(loans0.filter((r) => r.source!.cells.O.formula).every((r) => /^=L\d+\*K\d+$/.test(r.source!.cells.O.formula!)) && loans0.some((r) => r.source!.cells.O.formula), "column O's formulas are =L×K")
  assert.deepEqual([plan.totals.balances, plan.totals.sheetBalanceTotal], [318750290, 318750290], "Σ column O of the 174 loans = the sheet's own =Sum(O2:O192) total (O193)")
  const r32 = plan.rows.find((r) => r.row === 32)!
  assert.deepEqual([r32.source!.financedAmount, r32.terms!.initialBalance], [2746450, 2619516], "row 32: financed (F) ₹27,46,450 kept separate from the balance (O) ₹26,19,516")
  const sample = [5, 16, 32, 42, 49, 87, 114, 118, 119, 162, 192].map((row) => {
    const r = plan.rows.find((x) => x.row === row)!
    return `row ${row} SL ${r.serialNo} ${r.source!.loanAccountNo}: O ${r.source!.cells.O.value} → initial ${r.terms!.initialBalance} (K ${r.source!.pendingEmi}, L ${r.source!.amount}, F ${r.source!.financedAmount ?? "—"}) ${r.outcome}`
  })
  console.log(`  column O samples:\n    ${sample.join("\n    ")}`)

  await assert.rejects(api.emiLoans.importApply(bytes, "x.xlsx", ""), /Choose the date/, "the counts' date must be chosen")
  const imported = await api.emiLoans.importApply(bytes, "VISHAL TRANSPORT EMI DETAILS.xlsx", "2026-12-07")
  assert.deepEqual(imported, { imported: 174, processed: 0 })
  assert.equal(all().loans.length, 174)
  await assert.rejects(api.emiLoans.importApply(bytes, "VISHAL TRANSPORT EMI DETAILS.xlsx", "2026-12-07"), /No new loan/, "importing the same file again adds nothing")
  assert.equal((await api.emiLoans.importPlan(bytes, "x", "2026-12-07")).counts.ALREADY_IMPORTED, 174)
  const sl108 = all().loans.find((l) => l.source.serialNo === 108)!
  assert.equal(stateOf(sl108.id).status, "COMPLETED")
  const sl79 = all().loans.find((l) => l.source.serialNo === 79)!
  assert.equal(stateOf(sl79.id).status, "NEEDS_DETAILS")

  // 9: the 10th — every active loan debited on the 10th, processed together.
  at("2026-12-10")
  const dec10 = await api.emiProcessing.run()
  const day10 = all().loans.filter((l) => emi.dueDayOf(l.startDate) === 10 && stateOf(l.id).status !== "NEEDS_DETAILS")
  assert.equal(dec10.length, 24, "24 loans are debited on the 10th: 24 deductions on 10 Dec 2026")
  assert.equal(day10.length, 24)
  assert.ok(dec10.every((n) => n.dueDate === "2026-12-10" && n.amount === n.scheduledAmount && n.emisAfter === n.emisBefore - 1 && n.balanceAfter === round2(n.balanceBefore - n.amount)), "each MIN(debit, balance) = the debit; one EMI less")
  assert.equal((await api.emiProcessing.run()).length, 0, "running again the same day: nothing")
  const realSummary = emi.emiSummary(emi.emiViews(all().loans, all().deductions, all().adjustments), todayISO())
  assert.deepEqual([realSummary.active, realSummary.completed, realSummary.attention, realSummary.deductions, realSummary.overdue.count], [171, 1, 2, 24, 0])
  console.log(`  real workbook: ${plan.counts.toImport} loans (${plan.counts.ACTIVE} active, ${plan.counts.NEEDS_DETAILS} need details, ${plan.counts.COMPLETED} completed), ${plan.counts.SKIPPED} rows skipped, ${plan.sharedAccounts.length} shared account numbers; Σ initial balances (column O) ${plan.totals.balances}; 10 Dec 2026: ${dec10.length} EMIs deducted`)

  /* ============================================================== 5 the monthly schedule */
  assert.equal(emi.dueIn("2027-02", 31), "2027-02-28")
  assert.equal(emi.dueIn("2028-02", 31), "2028-02-29", "leap year")
  assert.deepEqual([0, 1, 2, 3, 4].map((k) => emi.nthDue("2027-01-31", 31, k)), ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"], "the 31st: the last day of shorter months, back to the 31st after")
  assert.deepEqual([emi.firstDueAfter("2026-12-07", 1), emi.firstDueAfter("2026-12-07", 7), emi.firstDueAfter("2026-12-07", 10), emi.firstDueAfter("2026-12-31", 31)], ["2027-01-01", "2027-01-07", "2026-12-10", "2027-01-31"], "strictly after the counts' date")
  assert.deepEqual(emi.sheetDate({ raw: "01.08.2024", type: "s" }), { iso: "2024-08-01", error: null })
  assert.deepEqual(emi.sheetDate({ raw: "45505", type: "n" }), { iso: "2024-08-01", error: null }, "an Excel date serial")
  assert.equal(emi.sheetDate({ raw: "31.02.2026", type: "s" }).iso, null, "no such date")

  /* ============================================================== 6–10, 14 a synthetic workbook */
  reset()
  at("2026-11-20")
  const book = xlsx(zipStored, [
    [4, { B: "SL NO", D: "LOAN ACCOUT NUMBER", I: "START DATE", K: "PENDING EMI", L: "AMOUNT", M: "x" }],
    // A: the ₹9,000 / ₹4,000 / 3 example — O (₹9,000) differs from K × L (₹12,000) and from F (₹3,00,000): O is used.
    [5, { B: 1, C: "01.12.2026", D: "800123222", E: 5115115115, F: 300000, H: "TEST BUS A", I: "01.08.2024", J: "01.02.2027", K: { f: "3", v: 3 }, L: { f: "4000", v: 4000 }, M: "tata", O: 9000 }],
    [6, { B: 2, D: "SAME-DAY-B", H: "TEST BUS B", I: "01.09.2024", K: 10, L: 2500, M: "titan", O: { f: "L6*K6", v: 25000 } }],
    [7, { B: 3, D: "OVERDUE-C", H: "TEST BUS C", I: "05.06.2025", K: 12, L: 1000, M: "tata", O: 12000 }],
    [8, { B: 4, D: "DAY31-D", H: "TEST CAR", I: "31.01.2025", K: 6, L: 500, M: "car", O: 3000 }],
    [9, { C: "TOTAL", L: { f: "SUM(L5:L8)", v: 8000 }, O: { f: "SUM(O5:O8)", v: 49000 } }],
    [11, { B: 5, D: "NO-COUNT-E", H: "LOAN E", I: "01.01.2026", L: 700, M: "biz" }], // 17: no PENDING EMI, no column O → no balance
    [12, { B: 6, D: "BAD-AMOUNT-F", H: "LOAN F", I: "01.01.2026", K: 4, L: "abc", M: "biz", O: 400 }], // 17: AMOUNT not a number
    [13, { B: 7, H: "NO ACCOUNT", I: "01.01.2026", K: 2, L: 100, O: 200 }], // invalid: no account
    [14, { B: 8, D: 1234567890123456789, H: "LONG NUMBER", I: "01.01.2026", K: 2, L: 100, O: 200 }], // invalid: > 15 digits as a number
    [15, { B: 9, D: "800123222", H: "TEST BUS A2", I: "01.08.2024", K: 1, L: 50, M: "tata", O: 50, P: "past O", AC: 999 }], // shared account; P / AC ignored
    [16, { B: 10, D: "BAD-O-G", H: "LOAN G", I: "01.01.2026", K: 2, L: 100, M: "biz", O: "abc" }], // 6: column O not a number → flagged
    [17, { B: 11, D: "NEG-O-H", H: "LOAN H", I: "01.01.2026", K: 2, L: 100, M: "biz", O: -5 }], // column O negative → flagged
  ])
  const sp = await api.emiLoans.importPlan(book, "synthetic.xlsx", "2026-11-30")
  assert.deepEqual(sp.sheets, ["Pvt ltd loan", "VTT Loan"])
  assert.deepEqual(Object.fromEntries(sp.rows.map((r) => [r.row, r.outcome])), { 4: "SKIPPED", 5: "ACTIVE", 6: "ACTIVE", 7: "ACTIVE", 8: "ACTIVE", 9: "SKIPPED", 11: "NEEDS_DETAILS", 12: "NEEDS_DETAILS", 13: "INVALID", 14: "INVALID", 15: "ACTIVE", 16: "NEEDS_DETAILS", 17: "NEEDS_DETAILS" })
  assert.deepEqual(sp.rows.find((r) => r.row === 11)!.reasons, ["No PENDING EMI", "Column O (remaining loan balance) is blank — flagged for review"], "6 / 17: a missing column O is flagged — never replaced by another value")
  assert.equal(sp.rows.find((r) => r.row === 11)!.terms!.initialBalance, null, "…no balance (not K × L, not F)")
  assert.deepEqual(sp.rows.find((r) => r.row === 16)!.reasons, ["Column O (remaining loan balance): “abc” isn't a number — flagged for review"])
  assert.match(sp.rows.find((r) => r.row === 17)!.reasons[0], /Column O \(remaining loan balance\) is negative/)
  const p5 = sp.rows.find((r) => r.row === 5)!
  assert.deepEqual([p5.terms!.initialBalance, p5.source!.financedAmount, p5.source!.pendingEmi! * p5.source!.amount!], [9000, 300000, 12000], "1 / 2: the balance is column O (₹9,000) — not F (₹3,00,000), not K × L (₹12,000)")
  assert.ok(p5.warnings.some((w) => w.startsWith("Column O ₹9,000.00 differs from PENDING EMI × AMOUNT (₹12,000.00)")), "…and the difference is shown in the preview")
  assert.deepEqual([sp.totals.balances, sp.totals.sheetBalanceTotal], [9000 + 25000 + 12000 + 3000 + 400 + 50, 49000], "Σ column O of the loans to import; the sheet's =SUM(O…) row")
  assert.match(sp.rows.find((r) => r.row === 12)!.reasons[0], /AMOUNT: “abc” isn't a number/)
  assert.deepEqual(sp.rows.find((r) => r.row === 13)!.reasons, ["No LOAN ACCOUNT NUMBER"], "invalid rows are listed with the reason — never silently dropped")
  assert.match(sp.rows.find((r) => r.row === 14)!.reasons[0], /more than 15 digits/)
  assert.ok(!Object.keys(sp.rows.find((r) => r.row === 15)!.source!.cells).some((c) => c > "O" || c.length > 1), "2: columns past O are never read")
  assert.deepEqual(sp.sharedAccounts, [{ account: "800123222", rows: [5, 15] }])
  const res = await api.emiLoans.importApply(book, "synthetic.xlsx", "2026-11-30")
  assert.deepEqual(res, { imported: 9, processed: 0 }, "9 loans (4 flagged for details / review); the 2 invalid rows aren't imported")
  const loanOf = (acc: string, vehicle?: string) => all().loans.find((l) => l.source.loanAccountNo === acc && (!vehicle || l.source.vehicle === vehicle))!
  const A = loanOf("800123222", "TEST BUS A")
  assert.deepEqual([A.initialBalance, A.balanceBasis, A.monthlyDebit, A.emiCount, A.firstDueDate, A.source.financedAmount], [9000, "SHEET", 4000, 3, "2026-12-01", 300000], "1: initial ₹9,000 straight from column O; K 3, L ₹4,000; F kept separately")

  // 18: a flagged balance corrected — reason required, audited with the previous and new value.
  const G = loanOf("BAD-O-G")
  assert.deepEqual([stateOf(G.id).status, G.initialBalance], ["NEEDS_DETAILS", null], "6: flagged (column O unusable), never deducted")
  await assert.rejects(api.emiLoans.correct(G.id, "initialBalance", 200, " "), /reason/i, "a correction needs a reason")
  await assert.rejects(api.emiLoans.correct(G.id, "initialBalance", -5, "Bank statement"), /negative/)
  await api.emiLoans.correct(G.id, "initialBalance", 200, "Bank statement of 30-11-2026")
  const corr = (await api.audit.list()).find((e) => e.recordId === G.id && e.action === "UPDATED")!
  assert.deepEqual([corr.reason, corr.actor.role, corr.module, corr.changes.find((c) => c.field === "initialBalance")?.before, corr.changes.find((c) => c.field === "initialBalance")?.after], ["Bank statement of 30-11-2026", "DEV", "EMI", null, 200], "who, why, previous and new value, when (event time)")
  assert.ok(corr.at)
  assert.deepEqual([all().loans.find((l) => l.id === G.id)!.source.cells.O.value, all().loans.find((l) => l.id === G.id)!.balanceBasis], ["abc", "ENTERED"], "the imported values are never overwritten; the basis says it was entered")
  assert.equal(all().loans.find((l) => l.id === A.id)!.source.pendingEmi, 3)

  // 6: 1 Dec — ₹9,000 / ₹4,000 / 3 EMIs; 9: B is debited the same day.
  at("2026-12-01")
  const c1 = await api.emiProcessing.run()
  const nA1 = c1.find((n) => n.loanId === A.id)!
  assert.deepEqual([nA1.balanceBefore, nA1.amount, nA1.balanceAfter, nA1.emisBefore, nA1.emisAfter, nA1.status], [9000, 4000, 5000, 3, 2, "ACTIVE"], "cycle 1: ₹9,000 − ₹4,000 = ₹5,000; 3 → 2")
  assert.deepEqual(c1.map((n) => all().loans.find((l) => l.id === n.loanId)!.source.vehicle).sort(), ["LOAN G", "TEST BUS A", "TEST BUS A2", "TEST BUS B"], "9: every loan due on 1 Dec, together (the shared-account loan separately; G active since its balance was corrected)")
  assert.equal(stateOf(A.id).nextDue, "2027-01-01")
  // 14: the notification — every field, persisted.
  assert.deepEqual(
    [nA1.loanAccountNo, nA1.vehicle, nA1.company, nA1.dueDate, nA1.scheduledAmount, nA1.readAt],
    ["800123222", "TEST BUS A", "tata", "2026-12-01", 4000, null],
    "the notification: loan, vehicle, company, date, scheduled and actual amount, balances, counts, status — unread"
  )
  assert.ok(all().notifications.some((n) => n.id === nA1.id), "stored (read back as after a restart)")
  at("2027-01-01")
  const nA2 = (await api.emiProcessing.run()).find((n) => n.loanId === A.id)!
  assert.deepEqual([nA2.balanceBefore, nA2.amount, nA2.balanceAfter, nA2.emisBefore, nA2.emisAfter], [5000, 4000, 1000, 2, 1], "cycle 2: ₹5,000 → ₹1,000; 2 → 1")
  // 7, 8: the final partial deduction and completion.
  at("2027-02-01")
  const nA3 = (await api.emiProcessing.run()).find((n) => n.loanId === A.id)!
  assert.deepEqual([nA3.balanceBefore, nA3.scheduledAmount, nA3.amount, nA3.balanceAfter, nA3.emisBefore, nA3.emisAfter, nA3.status], [1000, 4000, 1000, 0, 1, 0, "COMPLETED"], "cycle 3: MIN(₹4,000, ₹1,000) = ₹1,000; 1 → 0; Completed")
  assert.deepEqual([stateOf(A.id).status, stateOf(A.id).balance, stateOf(A.id).remaining, stateOf(A.id).nextDue], ["COMPLETED", 0, 0, null], "8: no future EMI scheduled")
  at("2027-03-01")
  assert.equal((await api.emiProcessing.run()).filter((n) => n.loanId === A.id).length, 0, "a completed loan is never debited again")
  assert.deepEqual(all().deductions.filter((d) => d.loanId === A.id).map((d) => d.amount), [4000, 4000, 1000], "never negative, never above the balance")

  // 10: C (the 5th) was never processed since 5 Dec: each overdue month is its own deduction.
  const C = loanOf("OVERDUE-C")
  const cDed = all().deductions.filter((d) => d.loanId === C.id).map((d) => d.dueDate)
  assert.deepEqual(cDed, ["2026-12-05", "2027-01-05", "2027-02-05"], "overdue EMIs processed one by one, in order, on the next run")
  // D (the 31st): 31 Dec, 31 Jan, 28 Feb.
  const D = loanOf("DAY31-D")
  assert.deepEqual(all().deductions.filter((d) => d.loanId === D.id).map((d) => d.dueDate), ["2026-12-31", "2027-01-31", "2027-02-28"], "5: the 31st in a short month = its last day")
  assert.equal(stateOf(D.id).nextDue, "2027-03-31", "…and the 31st again after")

  /* ============================================================== 11–13 never twice */
  const count = () => all().deductions.length
  const before = count()
  forgetCached([...COLLECTION_KEYS]) // 11: the app reopened
  assert.equal((await api.emiProcessing.run()).length, 0, "11: reopening processes nothing twice")
  forgetCached([...EMI]) // 12: a page refresh
  await api.emiProcessing.run()
  assert.equal(count(), before, "12: refreshing processes nothing twice")
  at("2027-03-05")
  const [t1, t2] = await Promise.all([api.emiProcessing.run(), api.emiProcessing.run()]) // 13: two runs at once
  assert.equal(t1.length + t2.length, 1, "13: two simultaneous runs process C's 5 Mar EMI once")
  // 13: a second tab whose cached copy is stale: another tab processed (in storage) after this one read.
  at("2027-04-01")
  const raw = (k: string) => storage.getItem(k)
  const KEYS = ["vt:emiDeductions", "vt:emiNotifications", "vt:auditEvents"]
  const stale = Object.fromEntries(KEYS.map((k) => [k, raw(k)]))
  const other = await api.emiProcessing.run() // "the other tab" processes 1 Apr…
  assert.ok(other.length > 0)
  const processed = Object.fromEntries(KEYS.map((k) => [k, raw(k)]))
  for (const k of KEYS) storage.setItem(k, stale[k]!) // …this tab still holds the old copy in memory:
  forgetCached([...EMI])
  all()
  for (const k of KEYS) storage.setItem(k, processed[k]!) // the other tab's write lands in storage behind it
  const again = await api.emiProcessing.run()
  assert.equal(again.length, 0, "13: a tab holding a stale copy re-reads storage under the lock — nothing twice")
  const keys = all().deductions.map((d) => d.key)
  assert.equal(new Set(keys).size, keys.length, "every (loan, due date) key at most once")
  const ids = new Set(all().deductions.map((d) => d.id))
  const auditKeys = (await api.audit.list()).filter((e) => e.recordType === "EMI deduction" && e.action === "CREATED" && ids.has(e.recordId)).map((e) => e.recordId)
  assert.deepEqual([auditKeys.length, new Set(auditKeys).size], [ids.size, ids.size], "exactly one audit event per deduction (none lost, none doubled)")

  /* ============================================================== 15 read / unread */
  const notes = all().notifications
  const unread = () => all().notifications.filter((n) => !n.readAt).length
  assert.equal(unread(), notes.length, "new notifications are unread")
  assert.equal(await api.emiNotifications.markRead([notes[0].id]), 1)
  assert.equal(await api.emiNotifications.markRead([notes[0].id]), 0, "twice is nothing")
  assert.equal(unread(), notes.length - 1)
  assert.equal(await api.emiNotifications.markRead(notes.map((n) => n.id)), notes.length - 1, "Mark all as read")
  assert.equal(all().notifications.length, notes.length, "reading never deletes one")
  assert.ok(all().notifications.every((n) => n.readAt), "read state persisted")

  /* ============================================================== 17 missing balances; 18 adjustments */
  const E = loanOf("NO-COUNT-E")
  assert.deepEqual([stateOf(E.id).status, E.initialBalance], ["NEEDS_DETAILS", null])
  assert.ok(!all().deductions.some((d) => d.loanId === E.id), "17: a loan with no balance is never debited")
  await api.emiLoans.correct(E.id, "emiCount", 2, "Count from the bank")
  assert.equal(stateOf(E.id).status, "NEEDS_DETAILS", "still no balance")
  const n0 = count()
  await api.emiLoans.correct(E.id, "initialBalance", 1400, "Balance from the bank")
  assert.ok(count() > n0, "complete again: its overdue EMIs are processed straight away")
  const F = loanOf("BAD-AMOUNT-F")
  await assert.rejects(api.emiLoans.correct(F.id, "monthlyDebit", 0, "typo"), /more than ₹0/)
  // 18: an adjustment — the deduction is kept, the balance follows the actual debit.
  const dC = all().deductions.find((d) => d.loanId === C.id && d.dueDate === "2027-01-05")!
  const balBefore = stateOf(C.id).balance!
  await assert.rejects(api.emiDeductions.adjust(dC.id, 0, ""), /reason/i)
  await api.emiDeductions.adjust(dC.id, 0, "EMI bounced — bank statement shows ₹0")
  assert.deepEqual(all().deductions.find((d) => d.id === dC.id), dC, "the processed deduction is unchanged")
  assert.equal(stateOf(C.id).balance, round2(balBefore + 1000), "the balance follows the adjusted amount")
  const adjEvent = (await api.audit.list()).find((e) => e.recordType === "EMI adjustment")!
  assert.deepEqual([adjEvent.reason, adjEvent.actor.role], ["EMI bounced — bank statement shows ₹0", "DEV"])
  assert.ok(!("update" in api.emiDeductions) && !("remove" in api.emiDeductions) && !("remove" in api.emiNotifications) && !("remove" in api.emiLoans), "no edit or delete of a deduction, notification or loan exists")

  /* ============================================================== the business CSV export (Export Completeness rule) */
  {
    const { buildBusinessTables } = await import("@/lib/backup/business-export")
    const tables = buildBusinessTables(await api.admin.businessData(), todayISO())
    const csv = (file: string) => {
      const t = tables.find((x) => x.file === file)!
      return t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])))
    }
    const d = all()
    const views = emi.emiViews(d.loans, d.deductions, d.adjustments)
    const loans = csv("finance/emi-loans.csv")
    assert.equal(loans.length, d.loans.length, "emi-loans.csv: one row per loan")
    for (const v of views) {
      const r = loans.find((x) => x["Sheet Row"] === v.loan.source.row && x["Loan Account Number"] === v.loan.source.loanAccountNo)!
      assert.deepEqual(
        [r["Current Outstanding Balance"], r["Remaining EMIs"], r["Next Due Date"], r["Status"], r["Initial Outstanding Balance"], r["Monthly Bank Debit"]],
        [v.state.balance, v.state.remaining, v.state.nextDue, emi.EMI_STATUS_LABEL[v.state.status], v.loan.initialBalance, v.loan.monthlyDebit],
        `emi-loans.csv row ${v.loan.source.row}: the register's figures (loanState)`
      )
    }
    assert.equal(csv("finance/emi-deductions.csv").length, d.deductions.length)
    assert.equal(csv("finance/emi-deductions.csv").find((x) => x["Due Date"] === "2027-01-05" && x["Loan Account Number"] === "OVERDUE-C")!["Amount Now (after adjustments)"], 0, "an adjusted deduction: its processed and current amount")
    assert.deepEqual(csv("finance/emi-adjustments.csv").map((x) => [x["Previous Amount"], x["Actual Amount"], x["Reason"]]), [[1000, 0, "EMI bounced — bank statement shows ₹0"]])
    assert.equal(csv("finance/emi-notifications.csv").length, d.notifications.length, "every notification, read and unread")
  }

  /* ============================================================== 16 Dev only (owner, 5 Dec 2026) */
  for (const role of ["OWNER", "EMPLOYEE", "EMP1", "TATA_ADBLUE", "ADBLUE"] as const) {
    setRole(role)
    for (const [name, call] of [
      ["emiLoans.list", () => api.emiLoans.list()],
      ["emiLoans.importPlan", () => api.emiLoans.importPlan(book, "x", "2026-11-30")],
      ["emiLoans.importApply", () => api.emiLoans.importApply(book, "x", "2026-11-30")],
      ["emiLoans.correct", () => api.emiLoans.correct(A.id, "monthlyDebit", 1, "test")],
      ["emiDeductions.list", () => api.emiDeductions.list()],
      ["emiDeductions.adjust", () => api.emiDeductions.adjust(dC.id, 5, "test")],
      ["emiAdjustments.list", () => api.emiAdjustments.list()],
      ["emiNotifications.list", () => api.emiNotifications.list()],
      ["emiNotifications.markRead", () => api.emiNotifications.markRead([notes[0].id])],
      ["emiProcessing.run", () => api.emiProcessing.run()],
    ] as const)
      await assert.rejects(call(), /Only Dev can use EMI/, `${role}: ${name} refused`)
    if (can(role, "audit")) assert.ok(!(await api.audit.list()).some((e) => e.module === "EMI"), `${role}: no EMI event in the Audit Log (it sees every other module's)`)
    assert.ok(!navFor(role).some((i) => i.href.startsWith("/emi")) && !mobileTabs(role).some((i) => i.href.startsWith("/emi")), `${role}: no EMI in the sidebar or tabs`)
    assert.ok(!unreleasedPageAllowed(role, "/emi") && !unreleasedPageAllowed(role, `/emi/${A.id}`) && !unreleasedPageAllowed(role, "/emi-notifications"), `${role}: EMI pages refused by URL`)
    for (const a of ["view", "create", "edit", "delete"] as const) assert.equal(can(role, "emi", a), false)
  }
  setRole("DEV")
  assert.ok((await api.emiLoans.list()).length > 0, "DEV: EMI")
  assert.ok(["/emi", "/emi-notifications"].every((h) => navFor("DEV").some((i) => i.href === h)), "DEV: EMI and EMI Notifications under Finance")
  assert.ok(unreleasedPageAllowed("DEV", "/emi") && unreleasedPageAllowed("DEV", `/emi/${A.id}`) && unreleasedPageAllowed("DEV", "/emi-notifications"))
  assert.equal(can("DEV", "emi", "delete"), true, "(nothing in EMI can be deleted: there is no delete method)")
  assert.ok(RESOURCES.includes("emi"))
  // The shared database's method list (server/erp/http.ts resolveMethod) refuses every EMI method.
  const { isBrowserOnlyMethod } = await import("./reads")
  for (const m of ["emiLoans.list", "emiLoans.importApply", "emiDeductions.adjust", "emiProcessing.run", "emiNotifications.markRead"]) assert.ok(isBrowserOnlyMethod(m), `the shared database never runs ${m}`)
  assert.ok(!isBrowserOnlyMethod("diesel.list") && !isBrowserOnlyMethod("expenses.list"), "(other methods still resolve)")
  assert.match(readFileSync(fileURLToPath(new URL("../server/erp/http.ts", import.meta.url)), "utf8"), /if \(isBrowserOnlyMethod\(name\)\) return null/, "resolveMethod applies it")

  console.log("EMI: Pvt ltd loan only, columns A–O (initial balance = column O, as stored), totals / headers / blanks skipped, shared accounts flagged, monthly dates (31st), ₹9,000 / ₹4,000 / 3 → ₹1,000 final → Completed, same-day loans, overdue months, reopen / refresh / two tabs without duplicates, notifications persisted, read / unread, Dev only, missing balances, corrections and adjustments audited: all checks passed")
}

/** A minimal .xlsx: "Pvt ltd loan" with the given cells (inline strings, numbers, formulas) and an empty "VTT Loan". */
type CellIn = string | number | { f: string; v: number }
function xlsx(zipStored: (f: { name: string; data: Uint8Array }[], when: Date) => Uint8Array<ArrayBuffer>[], rows: [number, Record<string, CellIn>][]) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  const cell = (ref: string, c: CellIn) =>
    typeof c === "string" ? `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>` : typeof c === "number" ? `<c r="${ref}"><v>${c}</v></c>` : `<c r="${ref}"><f>${esc(c.f)}</f><v>${c.v}</v></c>`
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>${rows.map(([r, cs]) => `<row r="${r}">${Object.entries(cs).map(([col, c]) => cell(`${col}${r}`, c)).join("")}</row>`).join("")}</sheetData></worksheet>`
  const enc = new TextEncoder()
  const files = [
    { name: "xl/workbook.xml", data: enc.encode(`<workbook><sheets><sheet name="Pvt ltd loan" sheetId="1" r:id="rId1"/><sheet name="VTT Loan" sheetId="2" r:id="rId2"/></sheets></workbook>`) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheet) },
    { name: "xl/worksheets/sheet2.xml", data: enc.encode(`<worksheet><sheetData><row r="5"><c r="D5" t="inlineStr"><is><t>VTT-ONLY-1</t></is></c></row></sheetData></worksheet>`) },
  ]
  const parts = zipStored(files, new Date("2026-12-01T00:00:00Z"))
  const out = new Uint8Array(parts.reduce((t, p) => t + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
