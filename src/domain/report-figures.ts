/**
 * The Dashboard's and the Reports page's figures (moved unchanged from their components, 1 Dec 2026), so the server can
 * work them out and send only the figures (`api.reports.dashboard` / `api.reports.figures`). Pure: the same dataset
 * gives the same figures on either backend. JSON-safe (no Map / Set), for the shared database's response.
 */
import { differenceInCalendarDays, parseISO, subDays } from "date-fns"
import {
  cashFlow,
  customerProfitability,
  dieselInRange,
  dieselLitresInRange,
  expensesInRange,
  invoiceViews,
  monthlySeries,
  payablesTotal,
  profitAndLoss,
  receivablesAging,
  receivablesTotal,
  revenueInRange,
  unbilledTrips,
  vehicleProfitability,
  type Dataset,
} from "./analytics"
import { buildDieselIndex } from "./diesel"
import { fuelWise, vehiclesByFuel } from "./expenditure"
import { monthKeysInRange, rangeForPreset, type DateRange, type PeriodPreset } from "./periods"
import { toISODate, todayDate } from "@/lib/format"

export function previousRange(r: DateRange): DateRange | null {
  if (r.from <= "2000-01-01") return null
  const days = differenceInCalendarDays(parseISO(r.to), parseISO(r.from)) + 1
  const to = subDays(parseISO(r.from), 1)
  return { from: toISODate(subDays(to, days - 1)), to: toISODate(to) }
}

const pct = (cur: number, prev: number) => (prev ? ((cur - prev) / Math.abs(prev)) * 100 : null)

/**
 * The fills each page's figures read: every date from `from` to `to` (both inclusive), or every fill ("all"). A superset
 * is fine — each figure filters its own range — but never less.
 */
export function dashboardSpan(preset: PeriodPreset, today = todayDate()): DateRange | "all" {
  if (preset === "all") return "all"
  const range = rangeForPreset(preset, today)
  const prev = previousRange(range)
  const trend = rangeForPreset("last_6_months", today)
  return { from: [range.from, prev?.from ?? range.from, trend.from].sort()[0], to: [range.to, trend.to].sort().at(-1)! }
}
export function reportSpan(preset: PeriodPreset, today = todayDate()): DateRange | "all" {
  return preset === "all" ? "all" : rangeForPreset(preset, today)
}

/** Dashboard (`/dashboard`). */
export function dashboardFigures(ds: Dataset, period: PeriodPreset, today: string) {
  const range = rangeForPreset(period)
  const prev = previousRange(range)
  const trendRange = rangeForPreset("last_6_months")
  const earliest = ds.trips.reduce((min, t) => (t.date < min ? t.date : min), today)
  const views = invoiceViews(ds, today)
  const revenue = revenueInRange(ds, range)
  const expenses = expensesInRange(ds, range)
  const diesel = dieselInRange(ds, range)
  const litres = dieselLitresInRange(ds, range)
  // Fuel by type (owner, 12 Nov 2026): the period's fills split by their vehicle's fuel, each fuel's figures from its
  // own fills (fuelWise); the fuel types shown = the active fleet's and the fills'. The same fills as "Fuel cost".
  const fleet = vehiclesByFuel(ds.vehicles.filter((v) => v.status === "ACTIVE" || v.status === "MAINTENANCE"))
  const fuels = fuelWise(
    buildDieselIndex(ds),
    ds.diesel.filter((e) => e.date >= range.from && e.date <= range.to),
    (["DIESEL", "PETROL", "EV"] as const).filter((f) => fleet[f] > 0)
  )
  const prevRevenue = prev ? revenueInRange(ds, prev) : 0
  const prevExpenses = prev ? expensesInRange(ds, prev) : 0
  const prevDiesel = prev ? dieselInRange(ds, prev) : 0
  const overdue = views.filter((v) => v.paymentStatus === "OVERDUE")
  const unbilled = unbilledTrips(ds)
  const activeVehicles = ds.vehicles.filter((v) => v.status === "ACTIVE")
  const recentCustomers = new Set(ds.trips.filter((t) => t.date >= toISODate(subDays(todayDate(), 30))).map((t) => t.customerId))
  return {
    range,
    revenue,
    expenses,
    profit: revenue - expenses,
    prevProfit: prevRevenue - prevExpenses,
    diesel,
    litres,
    fuels,
    fleet,
    deltas: {
      revenue: prev ? pct(revenue, prevRevenue) : null,
      expenses: prev ? pct(expenses, prevExpenses) : null,
      diesel: prev ? pct(diesel, prevDiesel) : null,
    },
    receivables: receivablesTotal(views),
    overdueAmount: overdue.reduce((s, v) => s + v.outstanding, 0),
    overdue: overdue.sort((a, b) => b.outstanding - a.outstanding),
    payables: payablesTotal(ds),
    activeVehicles: activeVehicles.length,
    workshop: ds.vehicles.filter((v) => v.status === "MAINTENANCE").length,
    totalVehicles: ds.vehicles.length,
    activeCustomers: ds.customers.filter((c) => c.status === "ACTIVE").length,
    recentCustomers: recentCustomers.size,
    series: monthlySeries(ds, monthKeysInRange(trendRange, 6, earliest)),
    customerProfit: customerProfitability(ds, range, views),
    vehicleProfit: vehicleProfitability(ds, range),
    unbilledCount: unbilled.length,
    unbilledValue: unbilled.reduce((s, t) => s + t.revenue, 0),
    tripsInRange: ds.trips.filter((t) => t.status === "COMPLETED" && t.date >= range.from && t.date <= range.to),
    /** Customer id → name (the overdue list). */
    customerNames: Object.fromEntries(ds.customers.map((c) => [c.id, c.name])) as Record<string, string>,
  }
}

/** Reports (`/reports`). */
export function reportFigures(ds: Dataset, period: PeriodPreset, today: string) {
  const range = rangeForPreset(period)
  const views = invoiceViews(ds, today)
  const earliest = ds.trips.reduce((m, t) => (t.date < m ? t.date : m), today)
  const months = monthKeysInRange(range, 12, earliest)
  return {
    range,
    months,
    series: monthlySeries(ds, months),
    customers: customerProfitability(ds, range, views).filter((c) => c.trips > 0 || c.outstanding > 0),
    vehicles: vehicleProfitability(ds, range).filter((v) => v.trips > 0 || v.totalCost > 0),
    pnl: profitAndLoss(ds, range),
    cash: cashFlow(ds, range),
    aging: receivablesAging(ds, views, today),
    /** Vehicle type code → name. */
    types: Object.fromEntries(ds.settings.vehicleTypes.map((t) => [t.code, t.name])) as Record<string, string>,
    // Fuel by type: the period's fills split by their vehicle's fuel (fuelWise — the same figures as the Diesel pages).
    fuels: fuelWise(buildDieselIndex(ds), ds.diesel.filter((e) => e.date >= range.from && e.date <= range.to)),
  }
}

export type DashboardFigures = ReturnType<typeof dashboardFigures>
export type ReportFigures = ReturnType<typeof reportFigures>

/** The figures as sent: customer logos (images) left out — neither page shows them. Same on both backends. */
export const withoutLogos = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (k, v) => (k === "logoDataUrl" ? null : v)))
