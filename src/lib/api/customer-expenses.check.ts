/**
 * npm run check:customer-expenses — Customer → Monthly Expenses (owner, 1 Dec 2026), on the real API with in-memory demo
 * data and the clock fixed at 25 Nov 2026: which records belong to a customer in a month (the assignment history on each
 * record's date), month boundaries, transfers and a back-dated return, vehicles with no assignment, broker bills naming
 * one / several / mixed / no vehicles, category selection (Select All, Clear All, any subset), no double counting, the
 * vehicle breakdown, empty months, the roles' categories, and the modules' own figures unchanged.
 */
import assert from "node:assert/strict"
import { setRole, loadCheckDemoData } from "./test-browser"

const FIXED = new Date("2026-11-25T04:30:00.000Z").getTime()
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length) super(...(args as [string]))
    else super(FIXED)
  }
  static now() {
    return FIXED
  }
}
globalThis.Date = FixedDate as DateConstructor

async function main() {
  loadCheckDemoData()
  const { api } = await import("./index")
  const { todayISO, round2 } = await import("@/lib/format")
  const { readCollection } = await import("@/lib/storage/local-store")
  const { blankExpense, customerOnDate, expenseAmountOf, monthSummary } = await import("@/domain/expenses")
  const { tyreTotals } = await import("@/domain/tyre")
  const { buildDieselIndex, groupMonth } = await import("@/domain/diesel")
  const { CUSTOMER_EXPENSE_CATEGORIES, customerMonthItems, categoryTotals, selectedTotal, vehicleBreakdown, vehiclesIncluded, customerExpenseCategoriesFor } = await import("@/domain/customer-expenses")
  type Cat = (typeof CUSTOMER_EXPENSE_CATEGORIES)[number]["key"]
  const today = todayISO()
  assert.equal(today, "2026-11-25")
  setRole("DEV")

  /* ---------------------------------------------------------------- fixtures: three new vehicles, every kind of record */
  // Two new customers, so only this check's vehicles ever work for them.
  const tmpl = (await api.customers.list()).find((c) => c.status === "ACTIVE")!
  const c1 = await api.customers.create({ ...tmpl, code: "CESA", shortName: "CE Alpha", name: "Customer Sheet Alpha" } as never)
  const c2 = await api.customers.create({ ...tmpl, code: "CESB", shortName: "CE Beta", name: "Customer Sheet Beta" } as never)
  const typeCode = (await api.vehicles.list())[0].typeCode
  const mkVeh = (regNo: string, customerId: string | null, since?: string) =>
    api.vehicles.create({ regNo, companyCode: "VT", typeCode, make: "", model: "", year: 0, seats: 55, fuelType: "DIESEL", mileageKmpl: 4.3, ownership: "OWNED", ownerName: null, status: "ACTIVE", odometerKm: 0, assignedCustomerId: customerId, defaultDriverId: null, insurance: { provider: "", policyNo: "", validTill: "", premium: 0 }, roadTax: { validTill: "", amount: 0, period: "ANNUAL" }, fitnessValidTill: "", permitValidTill: "", emiAmount: 0, notes: "", ...(since ? { assignedSince: since } : {}) } as never)
  const V = await mkVeh("TN70CE0001", null) // no customer yet: its whole history is set below
  const W = await mkVeh("TN70CE0002", c1.id, "2026-10-01")
  const X = await mkVeh("TN70CE0003", c2.id, "2026-10-01")
  const station = await api.fuelStations.create({ name: "Check Customer Sheet Pump" })
  const fill = (vehicleId: string, customerId: string | null, date: string, odometerKm: number, litres = 50) =>
    api.diesel.create({ date, vehicleId, customerId, vendorId: station.id, litres, rate: 95, odometerKm, billNo: "", paymentMode: "CREDIT" } as never)
  const base = (section: Parameters<typeof blankExpense>[0], patch: Partial<ReturnType<typeof blankExpense>>) => api.expenses.create({ ...blankExpense(section, today), ...patch })
  const supplier = await api.tyreMasters.create({ kind: "SUPPLIER", name: "Check Sheet Tyres" })
  const repair = (await api.tyreMasters.list()).find((m) => m.kind === "REPAIR_TYPE" && m.status === "ACTIVE")!
  await api.brokers.create("Check Sheet Broker")
  const bill = (date: string, vehicleIds: string[], amount: number) => base("BROKER", { entryType: "CHARGE", broker: "Check Sheet Broker", description: "Permit work", vehicleIds, amount, date })
  const buy = await api.adbluePurchases.create({ date: "2026-09-01", vendorName: "Check Sheet AdBlue", product: "AdBlue", buckets: 5, litresPerBucket: 20, pricePerBucket: 900, invoiceNo: "", notes: "" } as never)

  // Before any assignment: a fill and an office tyre invoice — nobody's.
  const dNone = await fill(V.id, null, "2026-09-30", 1000)
  const tOffice = await api.tyreInvoices.create({ date: "2026-09-25", vehicleId: V.id, office: true, supplierId: supplier.id, items: [{ repairTypeId: repair.id, quantity: 1, rate: 500, gstRate: 18, taxType: "CGST_SGST" }] })
  // V → c1 from 1 Oct (the month's first day).
  await api.vehicles.transfer(V.id, c1.id, "2026-10-01", "Check: sheet history")
  const dFirst = await fill(V.id, c1.id, "2026-10-01", 1100)
  const dW = await fill(W.id, c1.id, "2026-10-03", 500)
  const dX = await fill(X.id, c2.id, "2026-10-05", 700)
  const aB = await api.adblue.create({ date: "2026-10-05", vehicleId: V.id, customerId: c1.id, closingKm: 1150, quantityLitres: 10, invoiceNo: "", notes: "", source: "STOCK", adblueVendorId: buy.adblueVendorId } as never)
  const rt = await base("ROAD_TAX", { vehicleIds: [V.id], description: "MV TAX", taxType: "Same state", amount: 3000, companyCode: "VT", date: "2026-10-10" })
  const ins = await base("INSURANCE", { vehicleIds: [V.id], provider: "New India", policyNo: "P-CE", amount: 40000, validFrom: "2026-10-12", validTill: "2027-10-11", paymentMode: "NEFT", date: "2026-10-12" })
  const tyre = await api.tyreInvoices.create({ date: "2026-10-14", vehicleId: V.id, supplierId: supplier.id, items: [{ repairTypeId: repair.id, quantity: 2, rate: 1000, gstRate: 18, taxType: "CGST_SGST" }] })
  const bV = await bill("2026-10-15", [V.id], 2000)
  const bVW = await bill("2026-10-16", [V.id, W.id], 5000) // both c1's that day: c1's, once
  const bVX = await bill("2026-10-17", [V.id, X.id], 3000) // c1's and c2's: nobody's (never split)
  const bNone = await bill("2026-10-18", [], 1000) // no vehicle: nobody's
  const pay = await base("BROKER", { entryType: "PAYMENT", broker: "Check Sheet Broker", vehicleIds: [V.id], paidAmount: 1000, amount: 0, date: "2026-10-19", paymentDate: "2026-10-19" })
  // V → c2 from 20 Oct.
  await api.vehicles.transfer(V.id, c2.id, "2026-10-20", "Check: sheet history")
  const dMoved = await fill(V.id, c2.id, "2026-10-20", 1300)
  const fine = await base("FINE", { vehicleIds: [V.id], taxType: "Overspeed", amount: 1500, paymentStatus: "UNPAID", date: "2026-10-22" })
  const fit = await base("FITNESS", { vehicleIds: [V.id], description: "FC FEES", amount: 1250, date: "2026-10-26" }) // saved under c2 …
  // … then a back-dated return to c1 from 25 Oct (entered on the 25th of November).
  await api.vehicles.transfer(V.id, c1.id, "2026-10-25", "Check: back-dated return")
  const dLast = await fill(V.id, c1.id, "2026-10-31", 1500) // the month's last day
  const dNext = await fill(V.id, c1.id, "2026-11-01", 1600) // November
  assert.equal(fit.customerId, c2.id, "stamped on save, before the back-dated return")

  /* ---------------------------------------------------------------- the sheet, as the page builds it */
  const sheetFor = async (customerId: string, month: string) =>
    customerMonthItems({
      customerId,
      month,
      customerOn: customerOnDate(await api.assignments.list()),
      diesel: await api.diesel.listMonth(month),
      adblue: await api.adblue.listMonth(month),
      expenses: await api.expenses.list(),
      tyres: await api.tyreInvoices.list(),
    })
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort()
  const all = new Set(CUSTOMER_EXPENSE_CATEGORIES.map((c) => c.key))
  const s1 = await sheetFor(c1.id, "2026-10")
  const s2 = await sheetFor(c2.id, "2026-10")
  // Assignment history on each record's date: the transfer, the back-dated return, both month edges.
  assert.deepEqual(ids(s1.items), ids([dFirst, dW, aB, rt, ins, tyre, bV, bVW, fit, dLast]), "c1, October: V until the 19th and from the 25th, W all month")
  assert.deepEqual(ids(s2.items), ids([dX, dMoved, fine]), "c2, October: V from the 20th to the 24th, and X")
  assert.equal(s1.items.find((i) => i.id === fit.id)?.category, "FITNESS", "the fitness record saved under c2 is c1's after the back-dated return")
  assert.equal(readCollection("expenses").find((x) => x.id === fit.id)!.customerId, c2.id, "…and the stored record is never rewritten")
  // Never counted twice, and never someone else's: each October record in at most one sheet.
  assert.deepEqual(ids(s1.items).filter((id) => ids(s2.items).includes(id)), [], "no record in both customers' sheets")
  for (const nobody of [dNone, dNext, bVX, bNone, pay, tOffice]) assert.ok(![...s1.items, ...s2.items].some((i) => i.id === nobody.id), `${nobody.id}: in neither October sheet`)
  assert.deepEqual([s1.leftOut, s2.leftOut], [{ noVehicle: 1, shared: 1 }, { noVehicle: 1, shared: 1 }], "the bills left out are counted, so the total is never a mystery")
  assert.equal(s1.items.filter((i) => i.id === bVW.id).length, 1, "a bill naming two of c1's vehicles: once")
  // Vehicles without an assignment: September's fill is nobody's; the office invoice is nobody's.
  const sep1 = await sheetFor(c1.id, "2026-09")
  assert.ok(!sep1.items.some((i) => i.id === dNone.id || i.id === tOffice.id), "before the first assignment: no customer's")
  // Month boundaries: 1 Nov is November's.
  assert.ok((await sheetFor(c1.id, "2026-11")).items.some((i) => i.id === dNext.id), "1 November: in November")
  // An empty month.
  const empty = await sheetFor(c1.id, "2026-07")
  assert.deepEqual([empty.items.length, selectedTotal(empty.items, all), vehicleBreakdown(empty.items, all).length, vehiclesIncluded(empty.items, all)], [0, 0, 0, 0], "an empty month: nothing, ₹0.00")

  /* ---------------------------------------------------------------- the amounts: each module's own figure, unchanged */
  const listed = await api.diesel.listMonth("2026-10")
  const amount = (id: string) => listed.find((e) => e.id === id)!.amount
  const t = categoryTotals(s1.items)
  assert.equal(t.get("DIESEL")!.total, round2(amount(dFirst.id) + amount(dW.id) + amount(dLast.id)), "Diesel: the fills' amounts")
  // The Diesel module's own customer figure for October = the sheet's Diesel (every fill had an assignment that day).
  const idx = buildDieselIndex({ diesel: listed, dieselSummary: [], vehicles: await api.vehicles.list(), customers: await api.customers.list(), drivers: [], trips: [], assignments: await api.assignments.list() } as never)
  assert.equal(t.get("DIESEL")!.total, groupMonth(idx, c1.id, "2026-10").spend, "= the Diesel customer page's spend")
  const adb = (await api.adblue.list()).find((e) => e.id === aB.id)!
  assert.equal(t.get("ADBLUE")!.total, adb.amount, "AdBlue: the entry at its inventory cost, as the AdBlue list reports it")
  assert.deepEqual(await api.adblue.listMonth("2026-10"), (await api.adblue.list()).filter((e) => e.date.startsWith("2026-10")), "the month read = the full list's month")
  assert.deepEqual([t.get("ROAD_TAX")!.total, t.get("INSURANCE")!.total, t.get("FITNESS")!.total], [3000, 40000, 1250])
  assert.equal(t.get("TYRE")!.total, tyreTotals(tyre.items).grandTotal, "Tyres: the invoice's grand total")
  assert.equal(t.get("TYRE")!.total, 2360, "2 × ₹1,000 + 18% GST")
  assert.equal(t.get("BROKER")!.total, 7000, "Broker: the two bills (₹2,000 + ₹5,000) — never the payment")
  assert.equal(expenseAmountOf(pay), 0, "a broker payment is no expense")
  assert.equal(monthSummary("BROKER", readCollection("expenses"), "2026-10").expense, 11000, "the Broker month summary is unchanged: every October bill")
  assert.deepEqual(categoryTotals(s2.items).get("FINE"), { total: 1500, count: 1 })

  /* ---------------------------------------------------------------- category selection */
  const sum = (...cats: Cat[]) => round2(cats.reduce((a, c) => a + (t.get(c)?.total ?? 0), 0))
  const everything = sum(...CUSTOMER_EXPENSE_CATEGORIES.map((c) => c.key))
  assert.equal(selectedTotal(s1.items, all), everything, "Select All: every category")
  assert.equal(selectedTotal(s1.items, new Set()), 0, "Clear All: ₹0.00")
  for (const pick of [["DIESEL"], ["DIESEL", "BROKER"], ["ROAD_TAX", "INSURANCE", "FITNESS"], ["TYRE", "ADBLUE"]] as Cat[][])
    assert.equal(selectedTotal(s1.items, new Set(pick)), sum(...pick), `only ${pick.join(" + ")}`)
  // The vehicle breakdown adds up to the total, whatever is selected; the two-vehicle bill is one row.
  for (const sel of [all, new Set<Cat>(["DIESEL"]), new Set<Cat>(["BROKER"]), new Set<Cat>()]) {
    const rows = vehicleBreakdown(s1.items, sel)
    assert.equal(round2(rows.reduce((a, r) => a + r.total, 0)), selectedTotal(s1.items, sel), "vehicle rows add up to the total")
  }
  assert.ok(vehicleBreakdown(s1.items, all).some((r) => r.vehicleIds.length === 2 && r.total === 5000), "the V + W bill: one row, ₹5,000")
  assert.deepEqual([vehiclesIncluded(s1.items, all), vehiclesIncluded(s1.items, new Set(["ROAD_TAX"])), vehiclesIncluded(s1.items, new Set())], [2, 1, 0], "vehicles included: V and W; only V for Road Tax; none")
  // Selecting categories changes the displayed total only: the records are untouched.
  const before = JSON.stringify([readCollection("diesel_entries"), readCollection("expenses"), readCollection("tyre_invoices")])
  selectedTotal(s1.items, new Set(["DIESEL"]))
  assert.equal(JSON.stringify([readCollection("diesel_entries"), readCollection("expenses"), readCollection("tyre_invoices")]), before)

  /* ---------------------------------------------------------------- roles: each module's own permission */
  const keys = (role: Parameters<typeof customerExpenseCategoriesFor>[0]) => customerExpenseCategoriesFor(role).map((c) => c.key)
  assert.deepEqual(keys("DEV"), ["DIESEL", "ADBLUE", "ROAD_TAX", "FITNESS", "INSURANCE", "TYRE", "FINE", "BROKER"])
  assert.deepEqual(keys("OWNER"), ["DIESEL", "ADBLUE", "ROAD_TAX", "FITNESS", "INSURANCE", "TYRE", "FINE", "BROKER"])
  assert.deepEqual(keys("EMP1"), ["DIESEL", "ADBLUE", "ROAD_TAX", "FITNESS", "TYRE", "FINE", "BROKER"], "EMP 1: never Insurance")
  assert.deepEqual(keys("EMPLOYEE"), ["DIESEL", "ADBLUE", "TYRE"], "the Employee: no Expense section")
  setRole("EMP1")
  const emp1 = customerMonthItems({ customerId: c1.id, month: "2026-10", customerOn: customerOnDate(await api.assignments.list()), expenses: await api.expenses.list() })
  assert.ok(!emp1.items.some((i) => i.category === "INSURANCE") && emp1.items.some((i) => i.id === fit.id), "EMP 1's Expense data has no Insurance record to show")
  setRole("EMPLOYEE")
  await assert.rejects(api.expenses.list(), /expense/i, "the Employee can't load Expense records at all")
  setRole("DEV")

  console.log("customer monthly expenses: assignment history on each record's date (transfers, back-dated return, no assignment), month edges, empty months, broker bills (one / several / mixed / no vehicle, payments), Select All / Clear All / subsets, vehicle breakdown, no double counting, roles, the modules' own figures: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
