/**
 * Finance → EMI (owner, 5 Dec 2026). Pure rules — no storage, no UI — so the browser API today and a server job later
 * run exactly the same code.
 *
 *   Import      "Pvt ltd loan" sheet only, columns A–O only (VTT Loan and every column past O are never read). A loan row
 *               = a row with a SL NO or a LOAN ACCOUNT NUMBER; TOTAL rows, headers, the title and other non-loan rows are
 *               skipped with their reason. One loan per row (a shared account number is flagged, not merged).
 *   Balance     Initial outstanding = column O, the remaining loan balance, exactly as the sheet stores it (owner, 5 Dec
 *               2026) — never calculated (not K × L, not the financed amount). O blank, not a number, negative or with
 *               more than 2 decimals → flagged for review (no balance: never deducted until corrected). K = the pending
 *               EMI count, L = the monthly bank debit, F = the financed amount (kept separately).
 *   Schedule    The debit day = the START DATE's day. The first EMI = the first debit day after the date the PENDING
 *               EMI counts were as of (chosen in the preview); then monthly, on the same day — clamped to the last day
 *               of a shorter month (31 → 28 / 29 / 30) without changing the debit day.
 *   Deduction   Actual = MIN(monthly debit, remaining balance); never negative, never above the balance. Each one takes
 *               one EMI off the count and its amount off the balance; at a zero balance the count is 0 and the loan
 *               Completed. Unique per (loan, due date): the idempotency key `${loanId}|${dueDate}`.
 *   State       Current balance, remaining EMIs, next due date and status are always calculated from the terms, the
 *               deductions and their adjustments (`loanState`) — never stored, so they can't drift from the history.
 */
import { colNumber, type XlsxCell } from "@/lib/xlsx"
import { round2 } from "@/lib/format"
import type { EmiAdjustment, EmiDeduction, EmiLoan, EmiLoanStatus, EmiSourceRow } from "@/lib/types"

export const EMI_SHEET = "Pvt ltd loan"
export const EMI_LAST_COLUMN = "O"
export const EMI_COLUMNS = "ABCDEFGHIJKLMNO".split("")

export const EMI_STATUS_LABEL: Record<EmiLoanStatus, string> = { ACTIVE: "Active", COMPLETED: "Completed", NEEDS_DETAILS: "Needs details", NEEDS_REVIEW: "Needs review" }

/* ------------------------------------------------------------------ dates (ISO yyyy-MM-dd, calendar arithmetic only) */

const pad = (n: number) => String(n).padStart(2, "0")
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate() // m: 1–12
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`

/** The debit day in a month (yyyy-MM): `day`, or the month's last day when it is shorter. */
export function dueIn(month: string, day: number) {
  const [y, m] = month.split("-").map(Number)
  return iso(y, m, Math.min(day, daysIn(y, m)))
}
/** yyyy-MM plus `n` months. */
export function addMonths(month: string, n: number) {
  const [y, m] = month.split("-").map(Number)
  const k = y * 12 + (m - 1) + n
  return `${Math.floor(k / 12)}-${pad((k % 12) + 1)}`
}
export const dueDayOf = (startDate: string | null) => (startDate ? Number(startDate.slice(8, 10)) : null)
/** The first debit day strictly after `asOf`. */
export function firstDueAfter(asOf: string, day: number) {
  const here = dueIn(asOf.slice(0, 7), day)
  return here > asOf ? here : dueIn(addMonths(asOf.slice(0, 7), 1), day)
}
/** The k-th scheduled debit (k = 0: the first). */
export const nthDue = (firstDue: string, day: number, k: number) => dueIn(addMonths(firstDue.slice(0, 7), k), day)
export const isISODate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number(s.slice(8)) >= 1 && Number(s.slice(8)) <= daysIn(Number(s.slice(0, 4)), Number(s.slice(5, 7))) && Number(s.slice(5, 7)) >= 1 && Number(s.slice(5, 7)) <= 12

/** A date cell: text typed as dd.mm.yyyy / dd/mm/yyyy / dd-mm-yyyy, or an Excel date serial. null = blank or unreadable. */
export function sheetDate(cell: Pick<XlsxCell, "raw" | "type"> | undefined): { iso: string | null; error: string | null } {
  const raw = cell?.raw?.trim()
  if (!raw) return { iso: null, error: null }
  if (cell!.type === "n") {
    const serial = Number(raw)
    if (!Number.isFinite(serial) || serial < 1) return { iso: null, error: `“${raw}” isn't a date` }
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000)
    return { iso: iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()), error: null }
  }
  const m = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/)
  const out = m ? iso(Number(m[3]), Number(m[2]), Number(m[1])) : null
  return out && isISODate(out) ? { iso: out, error: null } : { iso: null, error: `“${raw}” isn't a date (dd.mm.yyyy)` }
}

/* ------------------------------------------------------------------ the import preview */

export type EmiRowOutcome = "ACTIVE" | "NEEDS_DETAILS" | "COMPLETED" | "INVALID" | "ALREADY_IMPORTED" | "SKIPPED"
export const IMPORTED_OUTCOMES: readonly EmiRowOutcome[] = ["ACTIVE", "NEEDS_DETAILS", "COMPLETED"]

export interface EmiImportRow {
  row: number
  serialNo: number | null
  outcome: EmiRowOutcome
  /** Why it is skipped, invalid or needs details. */
  reasons: string[]
  /** Imported as it is, but worth a look (an END DATE that disagrees, a shared account number…). */
  warnings: string[]
  source: EmiSourceRow | null
  /** The loan's terms as they would be imported (null for skipped / invalid rows). */
  terms: Pick<EmiLoan, "initialBalance" | "balanceBasis" | "monthlyDebit" | "emiCount" | "startDate" | "firstDueDate"> | null
  /** EMIs already due on the import day (processed straight after the import). */
  dueNow: number
}

export interface EmiImportPlan {
  file: string
  sheet: string
  sheets: string[]
  countsAsOf: string | null
  rows: EmiImportRow[]
  counts: Record<EmiRowOutcome, number> & { scanned: number; toImport: number }
  /**
   * Σ AMOUNT (L) of the loan rows vs the sheet's GRAND TOTAL (N); Σ column O of the loans to import vs the sheet's own
   * `=SUM(O…)` total row (null when it has none).
   */
  totals: { monthlyDebits: number; grandTotal: number | null; balances: number; sheetBalanceTotal: number | null }
  /** Account numbers on more than one row: each row is its own loan. */
  sharedAccounts: { account: string; rows: number[] }[]
}

const text = (c: XlsxCell | undefined) => (c?.raw ?? "").replace(/\s+/g, " ").trim()
const num = (c: XlsxCell | undefined) => {
  const t = text(c)
  if (!t) return { value: null, error: null }
  const n = Number(t)
  return Number.isFinite(n) ? { value: n, error: null } : { value: null, error: `“${t}” isn't a number` }
}
/** An account number exactly as stored: text as typed; a number cell → its integer digits (> 15 digits: Excel may have rounded it). */
function accountText(c: XlsxCell | undefined): { value: string; error: string | null } {
  const t = text(c)
  if (!t || c!.type !== "n") return { value: t, error: null }
  const n = Number(t)
  if (!Number.isSafeInteger(n) || String(n).length > 15) return { value: t, error: `${c!.ref} is a number with more than 15 digits — Excel may have rounded it; type it as text in the sheet` }
  return { value: String(n), error: null }
}
const TOTAL = /^(sub\s*)?(grand\s*)?total$/i

/**
 * The preview of an import: every row of the sheet that holds anything (columns A–O), classified. `countsAsOf` null =
 * not chosen yet (rows are still classified; no due date is worked out). `existing`: loans already imported (a row
 * imported before is ALREADY_IMPORTED, so importing the same file again adds nothing).
 */
export function planEmiImport(
  sheet: { sheets: string[]; rows: Map<number, Map<string, XlsxCell>> },
  opts: { file: string; countsAsOf: string | null; today: string; existing: Pick<EmiLoan, "source">[] }
): EmiImportPlan {
  const out: EmiImportRow[] = []
  const imported = new Set(opts.existing.map((l) => `${l.source.sheet}|${l.source.row}|${l.source.loanAccountNo}`))
  let grandTotal: number | null = null
  let sheetBalanceTotal: number | null = null
  for (const [row, cells] of [...sheet.rows.entries()].sort((a, b) => a[0] - b[0])) {
    const at = (col: string) => (colNumber(col) <= colNumber(EMI_LAST_COLUMN) ? cells.get(col) : undefined)
    const skip = (reason: string) => out.push({ row, serialNo: null, outcome: "SKIPPED", reasons: [reason], warnings: [], source: null, terms: null, dueNow: 0 })
    const filled = EMI_COLUMNS.filter((c) => text(at(c)) || at(c)?.formula)
    if (!filled.length) {
      skip(`Only blank text (${[...cells.keys()].map((c) => `${c}${row}`).join(", ")})`)
      continue
    }
    if (text(at("B")).toUpperCase() === "SL NO" || text(at("D")).toUpperCase().startsWith("LOAN ACCOU")) {
      skip("Column headers")
      continue
    }
    const o = at("O")
    if (o?.formula && /^=SUM\(O/i.test(o.formula) && num(o).value !== null) sheetBalanceTotal = num(o).value // the sheet's own Σ of column O
    const totalCell = EMI_COLUMNS.find((c) => TOTAL.test(text(at(c))))
    if (totalCell) {
      const l = at("L")
      const sums = [l, o].filter((c) => c?.formula && /^=SUM/i.test(c.formula)).map((c) => `${c!.ref} ${c!.formula} = ${c!.raw}`)
      skip(`${text(at(totalCell)).toUpperCase()} row${sums.length ? ` (${sums.join("; ")})` : ""} — a subtotal of the loans above it, not a loan`)
      continue
    }
    const serial = num(at("B")).value
    const account = accountText(at("D"))
    if (serial === null && !account.value) {
      skip(filled.length === 1 && at("H") && /EMI DETAILS/i.test(text(at("H"))) ? "Sheet title" : `Not a loan row — no SL NO or loan account number (${filled.map((c) => `${c}${row}`).join(", ")})`)
      continue
    }
    const n = at("N")
    if (n && num(n).value !== null) grandTotal = (grandTotal ?? 0) + num(n).value!

    const reasons: string[] = []
    const warnings: string[] = []
    const start = sheetDate(at("I"))
    const end = sheetDate(at("J"))
    const pending = num(at("K"))
    const amount = num(at("L"))
    const financed = num(at("F"))
    const remaining = num(o)
    const debit = accountText(at("E"))
    const source: EmiSourceRow = {
      file: opts.file,
      sheet: EMI_SHEET,
      row,
      serialNo: serial,
      groupDate: text(at("C")) || null,
      loanAccountNo: account.value,
      debitAccount: debit.value,
      financedAmount: financed.value,
      invoiceNo: text(at("G")),
      vehicle: text(at("H")),
      startDate: start.iso,
      endDate: end.iso,
      pendingEmi: pending.value,
      amount: amount.value,
      company: text(at("M")),
      remainingBalance: remaining.value,
      cells: Object.fromEntries(EMI_COLUMNS.filter((c) => at(c)).map((c) => [c, { value: at(c)!.raw, formula: at(c)!.formula }])),
    }
    if (!account.value) reasons.push("No LOAN ACCOUNT NUMBER")
    if (account.error) reasons.push(account.error)
    if (debit.error) warnings.push(debit.error.replace(" in the sheet", " (debit account)"))
    if (financed.error) warnings.push(`FINANCED AMOUNT: ${financed.error}`)
    if (end.error) warnings.push(`END DATE: ${end.error}`)
    if (reasons.length) {
      out.push({ row, serialNo: serial, outcome: "INVALID", reasons, warnings, source, terms: null, dueNow: 0 })
      continue
    }

    const count = pending.value
    const debitAmount = amount.value
    const countOk = count !== null && Number.isInteger(count) && count >= 0
    const amountOk = debitAmount !== null && debitAmount >= 0
    if (!countOk) reasons.push(pending.error ? `PENDING EMI: ${pending.error}` : count === null ? "No PENDING EMI" : `PENDING EMI ${count} isn't a whole number of EMIs`)
    if (!amountOk) reasons.push(amount.error ? `AMOUNT: ${amount.error}` : debitAmount === null ? "No AMOUNT (monthly debit)" : "AMOUNT is negative")
    // Column O = the remaining balance, used as stored — never calculated; anything unusable is flagged for review.
    const oValue = remaining.value
    const oProblem = !o || (!text(o) && !o.formula)
      ? `Column O (remaining loan balance) is blank — flagged for review`
      : remaining.error
        ? `Column O (remaining loan balance): ${remaining.error} — flagged for review`
        : oValue === null
          ? `Column O (remaining loan balance) has no value — flagged for review`
          : oValue < 0
            ? `Column O (remaining loan balance) is negative (${oValue}) — flagged for review`
            : round2(oValue) !== oValue
              ? `Column O (remaining loan balance) ${oValue} has more than 2 decimals — flagged for review`
              : null
    if (oProblem) reasons.push(oProblem)
    const balance = oProblem ? null : oValue
    const completed = balance === 0
    if (balance !== null && countOk && amountOk && round2(count! * debitAmount!) !== balance)
      warnings.push(`Column O ${fmtNum(balance)} differs from PENDING EMI × AMOUNT (${fmtNum(round2(count! * debitAmount!))}) — column O is used`)
    if (balance !== null && balance > 0 && countOk && count === 0) reasons.push(`PENDING EMI is 0 but column O shows ${fmtNum(balance)} outstanding — flagged for review`)
    if (!completed) {
      if (!start.iso) reasons.push(start.error ? `START DATE: ${start.error}` : "No START DATE — the debit day is unknown")
      if (amountOk && debitAmount === 0) reasons.push("AMOUNT is 0 with EMIs pending")
    }
    const firstDue = start.iso && opts.countsAsOf ? firstDueAfter(opts.countsAsOf, dueDayOf(start.iso)!) : null
    let dueNow = 0
    if (!completed && !reasons.length && firstDue) {
      const day = dueDayOf(start.iso)!
      while (dueNow < count! && nthDue(firstDue, day, dueNow) <= opts.today) dueNow++
      const last = nthDue(firstDue, day, count! - 1)
      if (end.iso && last.slice(0, 7) !== end.iso.slice(0, 7))
        warnings.push(`END DATE ${fmt(end.iso)} doesn't match: ${count} EMI${count === 1 ? "" : "s"} from ${fmt(firstDue)} end on ${fmt(last)}`)
    }
    if (imported.has(`${EMI_SHEET}|${row}|${account.value}`)) {
      out.push({ row, serialNo: serial, outcome: "ALREADY_IMPORTED", reasons: ["Imported before (same sheet row and account number)"], warnings, source, terms: null, dueNow: 0 })
      continue
    }
    out.push({
      row,
      serialNo: serial,
      outcome: completed ? "COMPLETED" : reasons.length ? "NEEDS_DETAILS" : "ACTIVE",
      reasons,
      warnings,
      source,
      terms: { initialBalance: balance, balanceBasis: "SHEET", monthlyDebit: amountOk ? debitAmount : null, emiCount: countOk ? count : null, startDate: start.iso, firstDueDate: firstDue },
      dueNow,
    })
  }

  const byAccount = new Map<string, number[]>()
  for (const r of out) if (r.source && r.outcome !== "SKIPPED") byAccount.set(r.source.loanAccountNo, [...(byAccount.get(r.source.loanAccountNo) ?? []), r.row])
  const sharedAccounts = [...byAccount.entries()].filter(([a, rows]) => a && rows.length > 1).map(([account, rows]) => ({ account, rows }))
  for (const s of sharedAccounts)
    for (const r of out.filter((x) => s.rows.includes(x.row))) r.warnings.push(`Account ${s.account} is also on row${s.rows.length > 2 ? "s" : ""} ${s.rows.filter((x) => x !== r.row).join(", ")} — imported as separate loans`)

  const counts = { ACTIVE: 0, NEEDS_DETAILS: 0, COMPLETED: 0, INVALID: 0, ALREADY_IMPORTED: 0, SKIPPED: 0, scanned: out.length, toImport: 0 }
  for (const r of out) counts[r.outcome]++
  counts.toImport = counts.ACTIVE + counts.NEEDS_DETAILS + counts.COMPLETED
  const loanRows = out.filter((r) => r.source)
  return {
    file: opts.file,
    sheet: EMI_SHEET,
    sheets: sheet.sheets,
    countsAsOf: opts.countsAsOf,
    rows: out,
    counts,
    totals: {
      monthlyDebits: round2(loanRows.reduce((t, r) => t + (r.source!.amount ?? 0), 0)),
      grandTotal,
      balances: round2(out.filter((r) => r.terms).reduce((t, r) => t + (r.terms!.initialBalance ?? 0), 0)),
      sheetBalanceTotal,
    },
    sharedAccounts,
  }
}

/* ------------------------------------------------------------------ a loan's state */

export interface LoanState {
  /** Current outstanding balance (null while the initial balance is unknown). */
  balance: number | null
  /** EMIs still to come (null while the EMI count is unknown). */
  remaining: number | null
  nextDue: string | null
  status: EmiLoanStatus
  /** Σ the deductions' amounts (adjusted ones at their adjusted amount). */
  deducted: number
  deductions: number
  /** What's missing (Needs details) or wrong (Needs review). */
  issues: string[]
}

/** A deduction's amount as it stands: its last adjustment's actual amount, else the amount processed. */
export function effectiveAmount(d: Pick<EmiDeduction, "id" | "amount">, adjustments: Pick<EmiAdjustment, "deductionId" | "actualAmount" | "createdAt">[]) {
  const mine = adjustments.filter((a) => a.deductionId === d.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return mine.length ? mine.at(-1)!.actualAmount : d.amount
}

export function loanState(
  loan: Pick<EmiLoan, "initialBalance" | "monthlyDebit" | "emiCount" | "startDate" | "firstDueDate">,
  deductions: Pick<EmiDeduction, "id" | "amount" | "dueDate">[],
  adjustments: Pick<EmiAdjustment, "deductionId" | "actualAmount" | "createdAt">[]
): LoanState {
  const n = deductions.length
  const deducted = round2(deductions.reduce((t, d) => t + effectiveAmount(d, adjustments), 0))
  const balance = loan.initialBalance === null ? null : round2(loan.initialBalance - deducted)
  const remainingRaw = loan.emiCount === null ? null : Math.max(0, loan.emiCount - n)
  const base = { deducted, deductions: n }
  if (balance !== null && balance === 0) return { ...base, balance: 0, remaining: 0, nextDue: null, status: "COMPLETED", issues: [] }
  if (balance !== null && balance < 0) return { ...base, balance, remaining: remainingRaw, nextDue: null, status: "NEEDS_REVIEW", issues: ["More was deducted than the outstanding balance — correct the balance or adjust a deduction"] }
  const issues = [
    loan.initialBalance === null && "the outstanding balance",
    (loan.monthlyDebit === null || loan.monthlyDebit <= 0) && "the monthly debit",
    loan.emiCount === null && "the EMI count",
    !loan.startDate && "the start date (debit day)",
  ].filter((x): x is string => !!x)
  if (issues.length) return { ...base, balance, remaining: remainingRaw, nextDue: null, status: "NEEDS_DETAILS", issues: [`Missing ${issues.join(", ")}`] }
  if (remainingRaw === 0) return { ...base, balance, remaining: 0, nextDue: null, status: "NEEDS_REVIEW", issues: ["No EMIs left but a balance is still outstanding — correct the balance or the EMI count"] }
  const day = dueDayOf(loan.startDate)!
  const last = [...deductions].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).at(-1)
  const nextDue = last ? dueIn(addMonths(last.dueDate.slice(0, 7), 1), day) : loan.firstDueDate
  if (!nextDue) return { ...base, balance, remaining: remainingRaw, nextDue: null, status: "NEEDS_DETAILS", issues: ["No first due date — set the start date"] }
  return { ...base, balance, remaining: remainingRaw, nextDue, status: "ACTIVE", issues: [] }
}

/* ------------------------------------------------------------------ processing */

export type PlannedDeduction = Omit<EmiDeduction, "id" | "createdAt" | "updatedAt" | "processedAt">
export const deductionKey = (loanId: string, dueDate: string) => `${loanId}|${dueDate}`

/**
 * The deductions due by `today` (India date) for one loan, oldest first: one per scheduled due date, each
 * MIN(monthly debit, remaining balance), until the loan is completed, runs out of EMIs or its next date is in the
 * future. Overdue months are each their own deduction. Never one whose key is in `taken`.
 */
export function dueDeductions(
  loan: Pick<EmiLoan, "id" | "initialBalance" | "monthlyDebit" | "emiCount" | "startDate" | "firstDueDate">,
  deductions: Pick<EmiDeduction, "id" | "amount" | "dueDate">[],
  adjustments: Pick<EmiAdjustment, "deductionId" | "actualAmount" | "createdAt">[],
  today: string,
  taken: ReadonlySet<string> = new Set()
): PlannedDeduction[] {
  const planned: PlannedDeduction[] = []
  const done = [...deductions]
  for (let step = 0; step < 1200; step++) {
    const s = loanState(loan, done, adjustments)
    if (s.status !== "ACTIVE" || !s.nextDue || s.nextDue > today || s.balance === null || s.remaining === null) break
    const key = deductionKey(loan.id, s.nextDue)
    if (taken.has(key)) break // already processed (another tab, or an earlier run): never twice
    const amount = round2(Math.min(loan.monthlyDebit!, s.balance))
    if (!(amount > 0)) break
    const balanceAfter = round2(s.balance - amount)
    const emisAfter = balanceAfter === 0 ? 0 : s.remaining - 1
    const after = loanState(loan, [...done, { id: key, amount, dueDate: s.nextDue }], adjustments)
    planned.push({ loanId: loan.id, key, dueDate: s.nextDue, scheduledAmount: loan.monthlyDebit!, amount, balanceBefore: s.balance, balanceAfter, emisBefore: s.remaining, emisAfter, statusAfter: after.status })
    done.push({ id: key, amount, dueDate: s.nextDue })
  }
  return planned
}

/* ------------------------------------------------------------------ corrections */

export type EmiCorrectable = "initialBalance" | "monthlyDebit" | "emiCount" | "startDate"
export const EMI_FIELD_LABEL: Record<EmiCorrectable, string> = { initialBalance: "Initial outstanding balance", monthlyDebit: "Monthly bank debit", emiCount: "EMI count (pending at import)", startDate: "Start date (debit day)" }

/** A corrected value, checked: an error message, or the clean value. */
export function correctionValue(field: EmiCorrectable, value: unknown): { value: number | string } | { error: string } {
  if (field === "startDate") return isISODate(value) ? { value } : { error: "Enter a valid start date" }
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN
  if (!Number.isFinite(n)) return { error: "Enter a number" }
  if (field === "emiCount") return Number.isInteger(n) && n >= 0 ? { value: n } : { error: "The EMI count is a whole number, 0 or more" }
  if (field === "monthlyDebit") return n > 0 ? { value: round2(n) } : { error: "The monthly debit is more than ₹0" }
  return n >= 0 ? { value: round2(n) } : { error: "The balance can't be negative" }
}

/** A rupee figure for messages built here (Indian grouping, 2 decimals). */
const fmtNum = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** dd-MM-yyyy (the app's date format) without a date library — for messages built here. */
const fmt = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`

/* ------------------------------------------------------------------ the register and its figures */

export interface EmiLoanView {
  loan: EmiLoan
  state: LoanState
  deductions: EmiDeduction[]
  adjustments: EmiAdjustment[]
  /** Other loans (sheet rows) with the same account number. */
  sharedWith: number
}

export function emiViews(loans: EmiLoan[], deductions: EmiDeduction[], adjustments: EmiAdjustment[]): EmiLoanView[] {
  const accounts = new Map<string, number>()
  for (const l of loans) accounts.set(l.source.loanAccountNo, (accounts.get(l.source.loanAccountNo) ?? 0) + 1)
  return loans.map((loan) => {
    const ds = deductions.filter((d) => d.loanId === loan.id).sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    const as = adjustments.filter((a) => a.loanId === loan.id)
    return { loan, state: loanState(loan, ds, as), deductions: ds, adjustments: as, sharedWith: (accounts.get(loan.source.loanAccountNo) ?? 1) - 1 }
  })
}

/** `iso` + n days (calendar). */
export function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const UPCOMING_DAYS = 30

/**
 * The EMI dashboard: Σ current balance of every loan not completed (a loan with an unknown balance adds nothing), loans
 * by status, every deduction made (Σ at its current, adjusted amount), the EMIs due in the next 30 days (each
 * MIN(debit, balance)) and the overdue ones still waiting (due today or earlier — processing normally leaves none).
 */
export function emiSummary(views: EmiLoanView[], today: string) {
  const open = views.filter((v) => v.state.status !== "COMPLETED")
  const active = views.filter((v) => v.state.status === "ACTIVE")
  const horizon = addDays(today, UPCOMING_DAYS)
  const upcoming = active.filter((v) => v.state.nextDue! > today && v.state.nextDue! <= horizon)
  const overdue = active.filter((v) => v.state.nextDue! <= today)
  const next = (v: EmiLoanView) => round2(Math.min(v.loan.monthlyDebit!, v.state.balance!))
  return {
    outstanding: round2(open.reduce((t, v) => t + Math.max(0, v.state.balance ?? 0), 0)),
    active: active.length,
    completed: views.length - open.length,
    attention: views.filter((v) => v.state.status === "NEEDS_DETAILS" || v.state.status === "NEEDS_REVIEW").length,
    deductions: views.reduce((t, v) => t + v.deductions.length, 0),
    deducted: round2(views.reduce((t, v) => t + v.state.deducted, 0)),
    upcoming: { count: upcoming.length, amount: round2(upcoming.reduce((t, v) => t + next(v), 0)) },
    overdue: { count: overdue.length, amount: round2(overdue.reduce((t, v) => t + next(v), 0)) },
  }
}
