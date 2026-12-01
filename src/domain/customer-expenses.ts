/**
 * Monthly Customer Expense Sheet (owner, 1 Dec 2026): what the customer's vehicles cost in one calendar month, by
 * category — from the records each module already keeps, at the amounts each module already reports. Nothing stored.
 *
 *   A record belongs to the customer its vehicle was assigned to ON THE RECORD'S DATE (the assignment history,
 *   `customerOnDate`: inclusive dates, the open-ended current assignment covers later dates) — never the vehicle's
 *   current `assignedCustomerId`. No assignment that day → no customer's sheet.
 *
 *   Diesel   = each fill's amount (pump fills litres × rate; tanker fills at their reported cost) — every vehicle fuel
 *              fill (diesel, petrol, EV charging), as the Diesel module's customer spend.
 *   AdBlue   = each entry's amount (stock draws at inventory cost, direct purchases at their own amount).
 *   Road Tax, Insurance, Fitness, Fines = each record's amount; Broker Charges = bills only (`expenseAmountOf`) — a bill
 *              naming several vehicles counts once, and only when every one of them was this customer's that day (it
 *              can't be split without inventing shares); a bill naming none belongs to no customer.
 *   Tyres    = each invoice's grand total (lines incl. GST, `tyreTotals`); "Office / No Customer" invoices: nobody's.
 *
 * Each record appears at most once, in one category, under at most one customer — so categories and vehicles add up to
 * the total. Choosing categories only changes which ones the total adds; the records and their amounts never change.
 */
import { expenseAmountOf } from "./expenses"
import { tyreTotals } from "./tyre"
import { monthKey, round2 } from "@/lib/format"
import { can, expenseSectionAllowed } from "@/lib/permissions"
import type { AdBlueEntry, DieselEntry, Expense, ExpenseSection, Role, TyreInvoice } from "@/lib/types"

export type CustomerExpenseCategory = "DIESEL" | "ADBLUE" | "TYRE" | ExpenseSection

/** The sheet's categories, in display order — every module that records a vehicle's cost. */
export const CUSTOMER_EXPENSE_CATEGORIES: { key: CustomerExpenseCategory; label: string }[] = [
  { key: "DIESEL", label: "Diesel" },
  { key: "ADBLUE", label: "AdBlue" },
  { key: "ROAD_TAX", label: "Road Tax" },
  { key: "FITNESS", label: "Fitness" },
  { key: "INSURANCE", label: "Insurance" },
  { key: "TYRE", label: "Tyres" },
  { key: "FINE", label: "Fines" },
  { key: "BROKER", label: "Broker Charges" },
]

/**
 * The categories a role may see — exactly each module's own permission: Diesel (`diesel`), AdBlue (`adblue`), Tyres
 * (`tyres`), and each Expense section as the Expense pages allow it (`expenseSectionAllowed`: Dev and the Owner every
 * section, EMP 1 never Insurance, the Employee none).
 */
export function customerExpenseCategoriesFor(role: Role) {
  return CUSTOMER_EXPENSE_CATEGORIES.filter((c) =>
    c.key === "DIESEL" ? can(role, "diesel") : c.key === "ADBLUE" ? can(role, "adblue") : c.key === "TYRE" ? can(role, "tyres") : expenseSectionAllowed(role, c.key)
  )
}

export interface CustomerExpenseItem {
  /** The source record's id (a diesel entry, AdBlue entry, expense record or tyre invoice). */
  id: string
  category: CustomerExpenseCategory
  date: string
  /** One vehicle; a broker bill may name several (all this customer's that day). */
  vehicleIds: string[]
  amount: number
  /** A short description for the transaction list (litres, description, bill number…). */
  detail: string
}

export interface CustomerMonthInput {
  customerId: string
  /** "yyyy-MM". */
  month: string
  /** vehicle id + date → the customer assigned that day (`customerOnDate(assignments)`). */
  customerOn: (vehicleId: string | undefined, date: string) => string | null
  /** Each source the role may see and that loaded; an absent source contributes nothing (and its category isn't offered). */
  diesel?: DieselEntry[]
  adblue?: AdBlueEntry[]
  expenses?: Expense[]
  tyres?: TyreInvoice[]
}

/** Broker bills of the month this customer's sheet leaves out, and why (shown, so the total is never a mystery). */
export interface LeftOut {
  /** A bill naming no vehicle. */
  noVehicle: number
  /** A bill naming vehicles of this customer and of another (or none) that day. */
  shared: number
}

const n = (x: number) => (Number.isFinite(x) ? x : 0)

/** The month's records that belong to the customer, one item per record. */
export function customerMonthItems(input: CustomerMonthInput): { items: CustomerExpenseItem[]; leftOut: LeftOut } {
  const { customerId, month, customerOn } = input
  const inMonth = (date: string) => monthKey(date) === month
  const mine = (vehicleId: string, date: string) => customerOn(vehicleId, date) === customerId
  const items: CustomerExpenseItem[] = []
  const leftOut: LeftOut = { noVehicle: 0, shared: 0 }
  for (const e of input.diesel ?? [])
    if (inMonth(e.date) && mine(e.vehicleId, e.date)) items.push({ id: e.id, category: "DIESEL", date: e.date, vehicleIds: [e.vehicleId], amount: n(e.amount), detail: `${e.litres} L${e.billNo ? ` · bill ${e.billNo}` : ""}` })
  for (const e of input.adblue ?? [])
    if (inMonth(e.date) && mine(e.vehicleId, e.date)) items.push({ id: e.id, category: "ADBLUE", date: e.date, vehicleIds: [e.vehicleId], amount: n(e.amount), detail: `${e.quantityLitres} L · ${e.source === "DIRECT" ? "direct purchase" : "from stock"}` })
  for (const x of input.expenses ?? []) {
    if (!inMonth(x.date)) continue
    const amount = expenseAmountOf(x)
    if (x.section === "BROKER") {
      if (x.entryType !== "CHARGE") continue // a payment or an opening balance is no new expense
      const owners = x.vehicleIds.map((v) => mine(v, x.date))
      if (!owners.length) {
        // A bill naming no vehicle belongs to no customer.
        leftOut.noVehicle += 1
        continue
      }
      if (owners.every(Boolean)) items.push({ id: x.id, category: "BROKER", date: x.date, vehicleIds: x.vehicleIds, amount, detail: [x.broker, x.billNo && `bill ${x.billNo}`, x.description].filter(Boolean).join(" · ") })
      else if (owners.some(Boolean)) leftOut.shared += 1
      continue
    }
    const vehicleId = x.vehicleIds[0]
    if (vehicleId && mine(vehicleId, x.date)) items.push({ id: x.id, category: x.section, date: x.date, vehicleIds: [vehicleId], amount, detail: [x.taxType, x.provider, x.description].filter(Boolean).join(" · ") })
  }
  for (const t of input.tyres ?? [])
    if (!t.office && inMonth(t.date) && mine(t.vehicleId, t.date)) items.push({ id: t.id, category: "TYRE", date: t.date, vehicleIds: [t.vehicleId], amount: tyreTotals(t.items).grandTotal, detail: `${t.items.length} line${t.items.length === 1 ? "" : "s"}${t.billNo ? ` · bill ${t.billNo}` : ""}` })
  items.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  return { items, leftOut }
}

/** Per category: its total and count (every category, selected or not — the breakdown always shows how the total is made). */
export function categoryTotals(items: CustomerExpenseItem[]) {
  const out = new Map<CustomerExpenseCategory, { total: number; count: number }>()
  for (const i of items) {
    const c = out.get(i.category) ?? { total: 0, count: 0 }
    c.total += i.amount
    c.count += 1
    out.set(i.category, c)
  }
  for (const c of out.values()) c.total = round2(c.total)
  return out
}

/** The displayed total: the selected categories only. */
export const selectedTotal = (items: CustomerExpenseItem[], selected: ReadonlySet<CustomerExpenseCategory>) => round2(items.filter((i) => selected.has(i.category)).reduce((t, i) => t + i.amount, 0))

/**
 * Per vehicle (selected categories): its total and each category's part. A broker bill naming several vehicles is one row
 * of its own ("several vehicles"), never split or counted twice — so the rows add up to the displayed total.
 */
export function vehicleBreakdown(items: CustomerExpenseItem[], selected: ReadonlySet<CustomerExpenseCategory>) {
  const rows = new Map<string, { key: string; vehicleIds: string[]; total: number; byCategory: Partial<Record<CustomerExpenseCategory, number>> }>()
  for (const i of items) {
    if (!selected.has(i.category)) continue
    const key = i.vehicleIds.join("+")
    const r = rows.get(key) ?? { key, vehicleIds: i.vehicleIds, total: 0, byCategory: {} }
    r.total += i.amount
    r.byCategory[i.category] = (r.byCategory[i.category] ?? 0) + i.amount
    rows.set(key, r)
  }
  return [...rows.values()]
    .map((r) => ({ ...r, total: round2(r.total), byCategory: Object.fromEntries(Object.entries(r.byCategory).map(([k, v]) => [k, round2(v)])) as Partial<Record<CustomerExpenseCategory, number>> }))
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))
}

/** Vehicles in the displayed total (selected categories): each vehicle once, also when a bill names several. */
export const vehiclesIncluded = (items: CustomerExpenseItem[], selected: ReadonlySet<CustomerExpenseCategory>) => new Set(items.filter((i) => selected.has(i.category)).flatMap((i) => i.vehicleIds)).size
