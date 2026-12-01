/**
 * Expense data in an export file (owner, 2 Dec 2026): what the restore checks before copying it into a browser, and
 * the figures the comparison utility (scripts/compare-exports.ts) and the checks compare between two exports. Pure —
 * the same calculations as the pages (domain/expenses.ts).
 */
import { BROKER_ENTRY_LABEL, EXPENSE_SECTIONS, allocatedFromPayment, brokerAccounts, expenseAmountOf, isBrokerBill, isBrokerPayment, paymentAdvance, textKey } from "@/domain/expenses"
import { round2 } from "@/lib/format"
import type { Broker, BrokerAllocation, Customer, Driver, Expense, ExpenseImportBatch, ExpenseMonthLock, ExpenseSection, Vehicle } from "@/lib/types"

/** The collections an Expense restore copies — always all five together. */
export const EXPENSE_RESTORE_COLLECTIONS = ["expenses", "brokers", "expense_month_locks", "expense_import_batches", "broker_allocations"] as const
export type ExpenseRestoreCollection = (typeof EXPENSE_RESTORE_COLLECTIONS)[number]

export interface ExpenseExport {
  expenses?: Expense[]
  brokers?: Broker[]
  expense_month_locks?: ExpenseMonthLock[]
  expense_import_batches?: ExpenseImportBatch[]
  broker_allocations?: BrokerAllocation[]
  vehicles?: Pick<Vehicle, "id" | "regNo">[]
  customers?: Pick<Customer, "id">[]
  drivers?: Pick<Driver, "id">[]
}

const list = <T,>(x: T[] | undefined) => x ?? []
const short = (x: Expense) => `${EXPENSE_SECTIONS[x.section]?.title ?? x.section} ${x.id} (${x.date})`

/**
 * Every link an Expense record holds, checked against the same file: `missing` blocks a restore (a vehicle, customer or
 * driver the file doesn't have; an allocation whose payment or bill is gone, not a broker payment / bill, or across
 * brokers); `warnings` don't (a broker name with no broker-list record — the shared database allows it, linking by name).
 */
export function expenseLinkProblems(c: ExpenseExport): { missing: string[]; warnings: string[] } {
  const vehicles = new Set(list(c.vehicles).map((v) => v.id))
  const customers = new Set(list(c.customers).map((v) => v.id))
  const drivers = new Set(list(c.drivers).map((v) => v.id))
  const brokerKeys = new Set(list(c.brokers).map((b) => textKey(b.name)))
  const byId = new Map(list(c.expenses).map((x) => [x.id, x]))
  const missing: string[] = []
  const warnings: string[] = []
  for (const x of list(c.expenses)) {
    for (const v of x.vehicleIds ?? []) if (!vehicles.has(v)) missing.push(`${short(x)}: vehicle ${v} is not in the file`)
    if (x.customerId && !customers.has(x.customerId)) missing.push(`${short(x)}: customer ${x.customerId} is not in the file`)
    if (x.driverId && !drivers.has(x.driverId)) missing.push(`${short(x)}: driver ${x.driverId} is not in the file`)
    if (x.section === "BROKER" && x.broker?.trim() && !brokerKeys.has(textKey(x.broker))) warnings.push(`${short(x)}: broker "${x.broker}" is not in the broker list`)
  }
  for (const a of list(c.broker_allocations)) {
    const pay = byId.get(a.paymentId)
    const bill = byId.get(a.billId)
    if (!pay) missing.push(`allocation ${a.id}: payment ${a.paymentId} is not in the file`)
    else if (!isBrokerPayment(pay)) missing.push(`allocation ${a.id}: ${a.paymentId} is not a broker payment`)
    if (!bill) missing.push(`allocation ${a.id}: bill ${a.billId} is not in the file`)
    else if (!isBrokerBill(bill)) missing.push(`allocation ${a.id}: ${a.billId} is not a broker bill or opening balance`)
    if (pay && bill && textKey(pay.broker) !== textKey(bill.broker)) missing.push(`allocation ${a.id}: payment and bill belong to different brokers`)
  }
  return { missing, warnings }
}

export interface ExpenseFigures {
  /** Records per category: the four sections and Broker bills / payments / opening balances. */
  counts: Record<string, number>
  /** Σ per category: the amount (a broker payment: the amount paid). */
  amounts: Record<string, number>
  /** Σ expense (expenseAmountOf: every section's amount; Broker — bills only). */
  totalExpense: number
  /** Σ broker payments. */
  totalPayments: number
  /** Σ Amount Paid recorded on older broker bills (settled on the bill itself, not a payment). */
  paidOnBills: number
  totalOutstanding: number
  vendorAdvances: number
  /** Payments by allocation state, and Σ allocations. */
  payments: { allocated: number; partlyAllocated: number; unallocated: number; allocatedAmount: number; unallocatedAmount: number }
  /** Per broker (textKey): outstanding and advance (brokerAccounts). */
  brokers: Record<string, { broker: string; charges: number; payments: number; outstanding: number; advance: number }>
  /** Record counts of the five collections. */
  collections: Record<ExpenseRestoreCollection, number>
}

const CATEGORY = (x: Expense) => (x.section === "BROKER" ? `Broker Charges · ${BROKER_ENTRY_LABEL[x.entryType ?? "CHARGE"]}` : EXPENSE_SECTIONS[x.section as ExpenseSection]?.title ?? x.section)

export function expenseFigures(c: ExpenseExport): ExpenseFigures {
  const all = list(c.expenses)
  const allocs = list(c.broker_allocations)
  const counts: Record<string, number> = {}
  const amounts: Record<string, number> = {}
  for (const x of all) {
    const k = CATEGORY(x)
    counts[k] = (counts[k] ?? 0) + 1
    amounts[k] = round2((amounts[k] ?? 0) + (isBrokerPayment(x) ? x.paidAmount : x.amount))
  }
  const pays = all.filter(isBrokerPayment)
  const state = { allocated: 0, partlyAllocated: 0, unallocated: 0, allocatedAmount: 0, unallocatedAmount: 0 }
  for (const p of pays) {
    const used = allocatedFromPayment(p.id, allocs)
    const left = paymentAdvance(p, allocs)
    if (used <= 0) state.unallocated++
    else if (left > 0) state.partlyAllocated++
    else state.allocated++
    state.allocatedAmount = round2(state.allocatedAmount + used)
    state.unallocatedAmount = round2(state.unallocatedAmount + left)
  }
  const accounts = brokerAccounts(all, allocs)
  return {
    counts,
    amounts,
    totalExpense: round2(all.reduce((t, x) => t + expenseAmountOf(x), 0)),
    totalPayments: round2(pays.reduce((t, x) => t + x.paidAmount, 0)),
    paidOnBills: round2(all.filter(isBrokerBill).reduce((t, x) => t + x.paidAmount, 0)),
    totalOutstanding: round2(accounts.reduce((t, a) => t + a.outstanding, 0)),
    vendorAdvances: round2(accounts.reduce((t, a) => t + a.advance, 0)),
    payments: state,
    brokers: Object.fromEntries(accounts.map((a) => [a.key, { broker: a.broker, charges: a.charges, payments: a.payments, outstanding: a.outstanding, advance: a.advance }])),
    collections: Object.fromEntries(EXPENSE_RESTORE_COLLECTIONS.map((k) => [k, list(c[k] as { id: string }[] | undefined).length])) as Record<ExpenseRestoreCollection, number>,
  }
}

/** Ids in one list and not the other, per collection. */
export function idDifferences(a: ExpenseExport, b: ExpenseExport, keys: readonly ExpenseRestoreCollection[] = EXPENSE_RESTORE_COLLECTIONS) {
  return keys.map((k) => {
    const ia = new Set(list(a[k] as { id: string }[] | undefined).map((x) => x.id))
    const ib = new Set(list(b[k] as { id: string }[] | undefined).map((x) => x.id))
    return { collection: k, onlyInA: [...ia].filter((id) => !ib.has(id)).sort(), onlyInB: [...ib].filter((id) => !ia.has(id)).sort() }
  })
}

/** Ids in both files whose record differs (any field). */
export function changedRecords(a: ExpenseExport, b: ExpenseExport) {
  const canon = (x: unknown): string => JSON.stringify(x, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([p], [q]) => p.localeCompare(q))) : v))
  return EXPENSE_RESTORE_COLLECTIONS.map((k) => {
    const mb = new Map(list(b[k] as { id: string }[] | undefined).map((x) => [x.id, canon(x)]))
    return { collection: k, ids: list(a[k] as { id: string }[] | undefined).filter((x) => mb.has(x.id) && mb.get(x.id) !== canon(x)).map((x) => x.id).sort() }
  })
}

/**
 * Two exports side by side: every figure, the links of each, the ids only one has and the records that differ. `same`
 * = nothing differs (figures, ids, record contents) and neither file has a missing link.
 */
export function compareExpenseExports(a: ExpenseExport, b: ExpenseExport) {
  const fa = expenseFigures(a)
  const fb = expenseFigures(b)
  const rows: { figure: string; a: number; b: number }[] = []
  const add = (figure: string, x: number | undefined, y: number | undefined) => rows.push({ figure, a: x ?? 0, b: y ?? 0 })
  for (const k of [...new Set([...Object.keys(fa.counts), ...Object.keys(fb.counts)])].sort()) {
    add(`Records · ${k}`, fa.counts[k], fb.counts[k])
    add(`Amount · ${k}`, fa.amounts[k], fb.amounts[k])
  }
  add("Total expense", fa.totalExpense, fb.totalExpense)
  add("Total payments", fa.totalPayments, fb.totalPayments)
  add("Amount Paid recorded on older bills", fa.paidOnBills, fb.paidOnBills)
  add("Total outstanding", fa.totalOutstanding, fb.totalOutstanding)
  add("Vendor advances", fa.vendorAdvances, fb.vendorAdvances)
  add("Payments fully allocated", fa.payments.allocated, fb.payments.allocated)
  add("Payments partly allocated", fa.payments.partlyAllocated, fb.payments.partlyAllocated)
  add("Payments unallocated", fa.payments.unallocated, fb.payments.unallocated)
  add("Allocated amount", fa.payments.allocatedAmount, fb.payments.allocatedAmount)
  add("Unallocated amount (advances)", fa.payments.unallocatedAmount, fb.payments.unallocatedAmount)
  for (const k of EXPENSE_RESTORE_COLLECTIONS) add(`Collection · ${k}`, fa.collections[k], fb.collections[k])
  const brokerRows = [...new Set([...Object.keys(fa.brokers), ...Object.keys(fb.brokers)])].sort().map((k) => ({
    broker: fa.brokers[k]?.broker ?? fb.brokers[k]?.broker ?? k,
    a: fa.brokers[k] ?? null,
    b: fb.brokers[k] ?? null,
  }))
  const links = { a: expenseLinkProblems(a), b: expenseLinkProblems(b) }
  const ids = idDifferences(a, b)
  const changed = changedRecords(a, b)
  const brokerSame = (x: (typeof brokerRows)[number]) => JSON.stringify(x.a) === JSON.stringify(x.b)
  const same =
    rows.every((r) => r.a === r.b) &&
    brokerRows.every(brokerSame) &&
    ids.every((d) => !d.onlyInA.length && !d.onlyInB.length) &&
    changed.every((d) => !d.ids.length) &&
    !links.a.missing.length &&
    !links.b.missing.length
  return { rows, brokerRows, links, ids, changed, same, brokerSame }
}
