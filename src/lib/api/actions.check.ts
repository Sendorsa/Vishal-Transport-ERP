/**
 * Runnable check for record actions (Edit / Delete / Archive):  npm run check:actions
 * Real API on in-memory demo data. Verifies that every delete is permitted, month-locked, audited
 * with its last snapshot, and that every total, ledger, inventory and carry-forward returns exactly
 * to where it was. See CLAUDE.md → "Record Actions: Edit, Delete and Archive".
 */
import assert from "node:assert/strict"
import { checkTanker, failure, setRole, tankerRecordsOf } from "./test-browser"

async function main() {
  const { api } = await import("./index")
  const { todayISO, round2 } = await import("@/lib/format")
  const { stationLedger, ledgerFor } = await import("@/domain/station-ledger")
  const { inventoryLedger, valueInventory, stockFor } = await import("@/domain/adblue-inventory")
  const { valueTankers, tankerLedger, tankerMoves, tankerPeriod, loadsAsStationPurchases } = await import("@/domain/tanker")

  const today = todayISO()
  const month = today.slice(0, 7)
  const [y, m] = month.split("-").map(Number)
  const ym = (mm: number) => `${mm < 1 ? y - 1 : mm > 12 ? y + 1 : y}-${String(((mm + 11) % 12) + 1).padStart(2, "0")}`
  const lastMonth = ym(m - 1)
  const nextMonth = ym(m + 1)

  setRole("OWNER")
  const TK = await checkTanker()
  const events = async (id: string) => (await api.audit.history(id)).map((e) => e.action)
  const logSize = async () => (await api.audit.list()).length

  /* ---------------------------------------------------------------- Shared fixtures */
  const vehicles = await api.vehicles.list()
  const vehicle = vehicles.find((v) => v.status === "ACTIVE" && v.fuelType === "DIESEL" && v.assignedCustomerId)!
  const customerId = vehicle.assignedCustomerId!
  const station = "dv_raghuveer"
  const odo0 = Math.max(vehicle.odometerKm, ...(await api.diesel.list()).filter((e) => e.vehicleId === vehicle.id).map((e) => e.odometerKm ?? 0))
  const fill = (litres: number, odometerKm: number, extra: object = {}) => ({ date: today, vehicleId: vehicle.id, customerId, vendorId: station, litres, rate: 95, odometerKm, billNo: "ACT", paymentMode: "CREDIT" as const, ...extra })

  // Figures a diesel delete must restore.
  const snapshotTotals = async () => {
    const diesel = await api.diesel.list()
    const loads = await api.tankerLoads.list()
    const purchases = [...diesel, ...loadsAsStationPurchases(loads)]
    const led = ledgerFor(stationLedger(station, purchases, await api.payments.list(), nextMonth), [month])
    const inMonth = diesel.filter((e) => e.date.startsWith(month))
    return {
      vehicleFills: diesel.filter((e) => e.vehicleId === vehicle.id).length,
      customerSpend: round2(inMonth.filter((e) => e.customerId === customerId).reduce((t, e) => t + e.amount, 0)),
      monthSpend: round2(inMonth.reduce((t, e) => t + e.amount, 0)),
      stationPurchased: led.purchased,
      stationCashAtPump: led.cashAtPump,
      stationClosing: led.closing,
      nextOpening: ledgerFor(stationLedger(station, purchases, await api.payments.list(), nextMonth), [nextMonth]).opening,
    }
  }

  /* ---------------------------------------------------------------- 1. Diesel: edit, delete, recalculation */
  const base = await snapshotTotals()
  const credit = await api.diesel.create(fill(100, odo0 + 300))
  const cash = await api.diesel.create(fill(50, odo0 + 600, { paymentMode: "CASH" }))
  await api.diesel.update(credit.id, { ...fill(110, odo0 + 300) }, "Incorrect litres entered")
  const mid = await snapshotTotals()
  assert.equal(round2(mid.customerSpend - base.customerSpend), round2(110 * 95 + 50 * 95))
  assert.equal(round2(mid.stationCashAtPump - base.stationCashAtPump), 4750)
  await api.diesel.remove(credit.id, "Duplicate entry")
  await api.diesel.remove(cash.id, "Check: test record")
  assert.deepEqual(await snapshotTotals(), base) // vehicle history, customer, month, station ledger, cash at pump, carry-forward: all back
  assert.deepEqual(await events(credit.id), ["CREATED", "UPDATED", "DELETED"])
  const del = (await api.audit.history(credit.id)).at(-1)!
  assert.deepEqual([del.reason, del.after, (del.before as { litres: number }).litres, del.module, del.recordType], ["Duplicate entry", null, 110, "Diesel", "Diesel entry"])
  assert.equal((await api.audit.list()).find((e) => e.id === del.id)!.recordExists, false) // history readable after the record is gone
  // Master records survive a transaction delete.
  assert.ok(await api.vehicles.get(vehicle.id))
  assert.ok(await api.customers.get(customerId))
  assert.ok(await api.fuelStations.get(station))

  /* ---------------------------------------------------------------- 2. Diesel Tanker: load, dispenses, inventory, carry-forward */
  const tank = async () => {
    const r = await tankerRecordsOf()
    const led = tankerLedger(tankerMoves(r), TK, nextMonth)
    return { stock: valueTankers(r).stock.get(TK)?.litres ?? 0, closing: tankerPeriod(led, [month]).closing, nextOpening: tankerPeriod(led, [nextMonth]).opening }
  }
  const t0 = await tank()
  const load = await api.tankerLoads.create({ tankerId: TK, date: today, stationId: "dv_lakshmitha", invoiceNo: "ACT-L", litres: 1000, rate: 95, notes: "" })
  const tankerFill = await api.diesel.create(fill(200, odo0 + 900, { vendorId: "dv_tanker", rate: 95, tankerId: TK }))
  const ext = await api.tankerDispenses.create({ tankerId: TK, date: today, vehicleNo: "KA01AB1234", litres: 100, notes: "Personal car" })
  await api.tankerDispenses.update(ext.id, { tankerId: TK, date: today, vehicleNo: "KA01AB1234", litres: 120, notes: "Personal car" }, "Wrong litres")
  await api.tankerLoads.update(load.id, { tankerId: TK, date: today, stationId: "dv_lakshmitha", invoiceNo: "ACT-L", litres: 1000, rate: 94, notes: "" }, "Rate correction")
  assert.deepEqual(await tank(), { stock: t0.stock + 680, closing: t0.closing + 680, nextOpening: t0.nextOpening + 680 })
  // A load whose diesel is already dispensed can't be deleted — refused, nothing recorded, nothing changed.
  const n0 = await logSize()
  await assert.rejects(api.tankerLoads.remove(load.id, "Check: test record"), /Insufficient tanker inventory/)
  assert.equal(await logSize(), n0)
  assert.ok((await api.tankerLoads.list()).some((l) => l.id === load.id))
  await api.tankerDispenses.remove(ext.id, "Entered twice")
  assert.equal((await tank()).stock, t0.stock + 800) // litres back into inventory
  await api.diesel.remove(tankerFill.id, "Check: test record") // a registered dispense is its diesel entry
  assert.equal((await tank()).stock, t0.stock + 1000)
  await api.tankerLoads.remove(load.id, "Check: test record")
  assert.deepEqual(await tank(), t0) // stock, month closing and next month's opening all back
  assert.deepEqual(await events(ext.id), ["CREATED", "UPDATED", "DELETED"])
  assert.deepEqual(await events(load.id), ["CREATED", "UPDATED", "DELETED"])

  /* ---------------------------------------------------------------- 3. AdBlue: purchase + entry, edit, delete */
  const ad = async () => {
    const p = await api.adbluePurchases.list()
    const e = await api.adblue.list()
    const led = inventoryLedger(p, e, nextMonth)
    return { stock: valueInventory(p, e).stockLitres, value: valueInventory(p, e).stockValue, consumed: stockFor(led, [month]).consumed, nextOpening: stockFor(led, [nextMonth]).opening }
  }
  const a0 = await ad()
  const purchase = await api.adbluePurchases.create({ date: today, vendorName: "Action Check Chemicals", product: "AdBlue", buckets: 10, litresPerBucket: 20, pricePerBucket: 900, invoiceNo: "", notes: "" })
  const draw = await api.adblue.create({ vehicleId: vehicle.id, customerId, date: today, closingKm: odo0 + 1000, quantityLitres: 15, invoiceNo: "", notes: "", adblueVendorId: purchase.adblueVendorId })
  await api.adblue.update(draw.id, { vehicleId: vehicle.id, customerId, date: today, closingKm: odo0 + 1000, quantityLitres: 20, invoiceNo: "", notes: "" }, "Incorrect litres entered")
  assert.deepEqual([(await ad()).stock, (await ad()).consumed], [a0.stock + 180, a0.consumed + 20])
  await assert.rejects(api.adbluePurchases.remove(purchase.id, "Check: test record"), /Insufficient AdBlue stock from Action Check Chemicals/) // its AdBlue is in use (by a draw from that vendor)
  await api.adblue.remove(draw.id, "Wrong vehicle")
  const a1 = await ad()
  assert.deepEqual([a1.stock, a1.consumed, a1.nextOpening], [a0.stock + 200, a0.consumed, a0.nextOpening + 200]) // stock, consumption, carry-forward
  await api.adbluePurchases.update(purchase.id, { date: today, vendorName: "Action Check Chemicals", product: "AdBlue", buckets: 5, litresPerBucket: 20, pricePerBucket: 900, invoiceNo: "", notes: "" })
  await api.adbluePurchases.remove(purchase.id, "Cancelled order")
  assert.deepEqual(await ad(), a0)
  assert.deepEqual(await events(draw.id), ["CREATED", "UPDATED", "DELETED"])
  assert.equal((await api.audit.history(draw.id)).at(-1)!.reason, "Wrong vehicle")
  assert.deepEqual(await events(purchase.id), ["CREATED", "UPDATED", "DELETED"])

  /* ---------------------------------------------------------------- 4. Fuel station payment: edit, delete, balances */
  const b0 = await snapshotTotals()
  const pay = await api.fuelStationPayments.create({ stationId: station, paymentDate: today, amount: 10000, paymentMode: "NEFT", notes: "", companyCode: "VT" })
  assert.equal(round2(b0.stationClosing - (await snapshotTotals()).stationClosing), 10000)
  await api.fuelStationPayments.update(pay.id, { paymentDate: today, amount: 12000, paymentMode: "CASH", notes: "" }, "Wrong payment amount")
  const b1 = await snapshotTotals()
  assert.deepEqual([round2(b0.stationClosing - b1.stationClosing), round2(b0.nextOpening - b1.nextOpening)], [12000, 12000]) // closing and next month's opening
  await api.fuelStationPayments.remove(pay.id, "Duplicate voucher")
  assert.deepEqual(await snapshotTotals(), b0)
  assert.deepEqual(await events(pay.id), ["PAYMENT_RECORDED", "UPDATED", "DELETED"])

  /* ---------------------------------------------------------------- 5. Authorization (API, not just the UI) */
  const entry = await api.diesel.create(fill(80, odo0 + 1200))
  const loadB = await api.tankerLoads.create({ tankerId: TK, date: today, stationId: "dv_lakshmitha", invoiceNo: "", litres: 100, rate: 95, notes: "" })
  const payB = await api.fuelStationPayments.create({ stationId: station, paymentDate: today, amount: 500, paymentMode: "UPI", notes: "", companyCode: "VT" })
  const trip = (await api.trips.list()).find((t) => !t.invoiceId && t.date.startsWith(month))!
  const n1 = await logSize()
  // The Employee has the Owner's access except Settings (owner, 5 Nov 2026): permission is checked first, so a missing
  // the Employee deletes nothing (owner, 16 Nov 2026), refused before the reason is checked; Settings and Settings → Data stay refused. A removed role acts as the Employee.
  for (const [role, call, msg] of [
    ["EMPLOYEE", () => api.diesel.remove(entry.id, ""), /can't delete/],
    ["EMPLOYEE", () => api.tankerLoads.remove(loadB.id, ""), /can't delete/],
    ["EMPLOYEE", () => api.fuelStationPayments.remove(payB.id, ""), /can't delete/],
    ["EMPLOYEE", () => api.payments.remove(payB.id, ""), /can't delete/],
    ["EMPLOYEE", () => api.trips.remove(trip.id, ""), /can't delete/],
    ["EMPLOYEE", () => api.settings.update({ companies: [] }), /can't/],
    ["EMPLOYEE", () => api.admin.resetDemoData(), /Only the Owner or Dev/],
    ["EMPLOYEE", () => api.admin.clearAllData(), /Only the Owner or Dev/],
    ["EMPLOYEE", () => api.admin.exportBackup(), /Only the Owner or Dev/],
    ["ACCOUNTANT", () => api.settings.update({ companies: [] }), /can't/],
    ["OPS_MANAGER", () => api.diesel.remove(entry.id, ""), /can't delete/], // a removed role acts as an Employee, who deletes nothing (16 Nov 2026)
    ["EMPLOYEE", () => api.diesel.remove(entry.id, "Employee attempt"), /can't delete fuel records/],
  ] as const) {
    setRole(role)
    await assert.rejects(call(), msg)
  }
  setRole("OWNER")
  assert.equal(await logSize(), n1) // refused actions record nothing
  assert.ok(await api.diesel.get(entry.id))
  assert.ok(await api.trips.get(trip.id))
  // Roles keep what their permissions grant: Employees edit fuel entries and payments; Dev deletes fuel entries.
  setRole("EMPLOYEE")
  await api.diesel.update(entry.id, fill(81, odo0 + 1200))
  await api.fuelStationPayments.update(payB.id, { paymentDate: today, amount: 550, paymentMode: "UPI", notes: "" })
  setRole("DEV")
  await api.fuelStationPayments.update(payB.id, { paymentDate: today, amount: 600, paymentMode: "UPI", notes: "" })
  await api.diesel.remove(entry.id, "Check: test record")
  setRole("OWNER")
  assert.deepEqual(await events(entry.id), ["CREATED", "UPDATED", "DELETED"])
  assert.deepEqual((await api.audit.history(entry.id)).map((e) => e.actor.role), ["OWNER", "EMPLOYEE", "DEV"])

  /* ---------------------------------------------------------------- 6. Month lock */
  const old = (await api.diesel.list()).find((e) => e.date.startsWith(lastMonth) && e.vendorId !== "dv_tanker")!
  setRole("EMPLOYEE") // edits like the Owner, but never in a locked month (owner, 5 Nov 2026); deletes nothing (16 Nov 2026)
  await assert.rejects(api.diesel.update(old.id, { date: old.date, vendorId: old.vendorId, litres: old.litres + 1, rate: old.rate, odometerKm: old.odometerKm, billNo: old.billNo, paymentMode: old.paymentMode }), /is locked/)
  await assert.rejects(api.diesel.remove(old.id, "Check: test record"), /can't delete/)
  setRole("OWNER") // the Owner can change any month (Monthly Sheet Lock)…
  assert.ok(await api.diesel.get(old.id))
  await api.diesel.remove(old.id, "Owner correction")
  assert.deepEqual(await events(old.id), ["DELETED"])
  // Station payments in a locked month: the Employee handles money, but not a locked month's.
  const oldPay = (await api.payments.list()).find((p) => p.categoryCode === "DIESEL_SETTLEMENT" && p.date < `${lastMonth}-01`)!
  setRole("EMPLOYEE")
  await assert.rejects(api.fuelStationPayments.remove(oldPay.id, "Check: test record"), /can't delete/)
  await assert.rejects(api.fuelStationPayments.update(oldPay.id, { paymentDate: oldPay.date, amount: oldPay.amount + 1, paymentMode: oldPay.mode, notes: "" }), /is locked/)
  setRole("OWNER")
  assert.ok(await api.payments.get(oldPay.id))

  /* ---------------------------------------------------------------- 7. Repeated clicks, failures */
  const dup = await api.diesel.create(fill(60, odo0 + 1500))
  await Promise.all([api.diesel.remove(dup.id, "Check: test record"), api.diesel.remove(dup.id, "Check: test record")]) // double click
  assert.deepEqual(await events(dup.id), ["CREATED", "DELETED"]) // one deletion, one event
  const keep = await api.diesel.create(fill(60, odo0 + 1800))
  failure.key = "vt:auditEvents"
  failure.once = true
  await assert.rejects(api.diesel.remove(keep.id, "Check: test record"), /simulated storage failure/) // the audit write fails…
  assert.ok(await api.diesel.get(keep.id)) // …so the delete is rolled back
  assert.deepEqual(await events(keep.id), ["CREATED"])

  /* ---------------------------------------------------------------- 8. Protected records: archive, never delete */
  for (const [name, svc] of [["customers", api.customers], ["vehicles", api.vehicles], ["drivers", api.drivers], ["fuelStations", api.fuelStations]] as const) {
    assert.ok(!("remove" in svc) && !("delete" in svc), `${name} must have no delete`)
    assert.ok("archive" in svc && "restore" in svc, `${name} must archive / restore`)
  }
  assert.ok(!("remove" in api.invoices) && "cancel" in api.invoices) // invoices are cancelled, kept for audit
  assert.ok(!("remove" in api.monthLocks) && !("remove" in api.settings))
  assert.deepEqual(Object.keys(api.audit).sort(), ["checkRestore", "editedIds", "history", "list", "markReviewed", "options", "page", "restoreDeleted", "unreviewedDeletions"]) // audit events can't be deleted, even your own

  /* ---------------------------------------------------------------- 9. Mandatory deletion reason (API, every delete path) */
  const r = await api.diesel.create(fill(70, odo0 + 2100))
  const n2 = await logSize()
  for (const bad of ["", "   ", "\t \n", "ab", undefined as unknown as string]) await assert.rejects(api.diesel.remove(r.id, bad), /reason/i)
  for (const call of [
    () => api.adblue.remove("x", " "),
    () => api.adbluePurchases.remove("x", ""),
    () => api.tankerLoads.remove("x", "  "),
    () => api.tankerDispenses.remove("x", ""),
    () => api.fuelStationPayments.remove("x", " "),
    () => api.payments.remove("x", ""),
    () => api.trips.remove("x", "   "),
  ])
    await assert.rejects(call(), /reason/i)
  assert.equal(await logSize(), n2) // nothing recorded
  assert.ok(await api.diesel.get(r.id)) // nothing deleted
  await api.diesel.remove(r.id, "  Wrong vehicle selected  ")
  const rd = (await api.audit.history(r.id)).at(-1)!
  assert.deepEqual([rd.action, rd.reason, (rd.before as { amount: number }).amount, (rd.before as { litres: number }).litres], ["DELETED", "Wrong vehicle selected", 6650, 70]) // trimmed reason + values before deletion
  assert.equal((await api.audit.list()).find((e) => e.id === rd.id)!.reason, "Wrong vehicle selected") // still there with the record gone

  /* ---------------------------------------------------------------- 10. Unreviewed deletions (Owner's badge) */
  const count = () => api.audit.unreviewedDeletions()
  const c0 = await count()
  assert.equal(c0, (await api.audit.list()).filter((e) => e.action === "DELETED").length) // nothing reviewed yet
  // Creating, editing, archiving, restoring and failed deletes don't count.
  const x = await api.diesel.create(fill(40, odo0 + 2400))
  await api.diesel.update(x.id, fill(41, odo0 + 2400), "fix")
  const cust = (await api.customers.list()).find((c) => c.status === "ACTIVE")!
  await api.customers.archive(cust.id)
  await api.customers.restore(cust.id)
  await assert.rejects(api.diesel.remove(x.id, " "), /reason/i)
  setRole("OWNER")
  assert.equal(await count(), c0)
  // Each successful deletion is one more — events, not records (a re-entered and re-deleted entry counts twice).
  await api.diesel.remove(x.id, "Duplicate entry")
  const again = await api.diesel.create(fill(41, odo0 + 2400))
  await api.diesel.remove(again.id, "Duplicate entry again")
  await Promise.all([api.diesel.remove(again.id, "Double click"), api.diesel.remove(again.id, "Double click")]) // already gone: no event
  assert.equal(await count(), c0 + 2)
  // Owner-level authority sees and clears the count: Owner, Dev and the Employee (5 Nov 2026; a removed role acts as it).
  for (const role of ["EMPLOYEE", "ACCOUNTANT"] as const) {
    setRole(role)
    assert.equal(await count(), c0 + 2)
    assert.equal(await api.audit.markReviewed([]), 0)
  }
  setRole("DEV")
  assert.equal(await count(), c0 + 2) // Dev sees the same count (reviewing is tested below as the Owner)
  setRole("OWNER")
  // Opening the log reviews nothing.
  await api.audit.list()
  assert.equal(await count(), c0 + 2)
  // Reviewing one event; repeats, retries and non-deletion ids change nothing.
  const deletions = (await api.audit.list()).filter((e) => e.action === "DELETED" && !e.review)
  const createdId = (await api.audit.list()).find((e) => e.action === "CREATED")!.id
  assert.equal(await api.audit.markReviewed([deletions[0].id, deletions[0].id, createdId, "nonsense"]), 1)
  assert.equal(await api.audit.markReviewed([deletions[0].id]), 0)
  assert.equal(await count(), c0 + 1)
  const reviewed = (await api.audit.list()).find((e) => e.id === deletions[0].id)!
  assert.deepEqual([reviewed.action, reviewed.reason, reviewed.review?.actor.role], [deletions[0].action, deletions[0].reason, "OWNER"]) // the event itself is unchanged
  // Mark all shown; the count reaches 0 and the history stays.
  await api.audit.markReviewed(deletions.map((e) => e.id))
  assert.equal(await count(), 0)
  assert.equal((await api.audit.list()).filter((e) => e.action === "DELETED").length, c0 + 2)
  // 10a. Vehicle page indicator (owner, 22 Nov 2026): the same review records, per vehicle.
  {
    const { vehicleDeletionsToReview } = await import("@/domain/audit")
    const other = vehicles.find((v) => v.id !== vehicle.id && v.status === "ACTIVE")!
    const flagged = async (id: string) => vehicleDeletionsToReview(await api.audit.list(), id)
    assert.equal((await flagged(vehicle.id)).length, 0, "reviewed deletions never show on the vehicle")
    const del = await api.diesel.create(fill(43, odo0 + 2500))
    await api.diesel.remove(del.id, "Wrong vehicle")
    const shown = await flagged(vehicle.id)
    assert.deepEqual(shown.map((e) => [e.recordId, e.reason]), [[del.id, "Wrong vehicle"]], "a new deletion shows on its vehicle")
    assert.equal((await flagged(other.id)).length, 0, "…and never on another vehicle")
    await api.audit.list()
    assert.equal((await flagged(vehicle.id)).length, 1, "opening the log or the list reviews nothing")
    assert.equal(await api.audit.markReviewed(shown.map((e) => e.id)), 1)
    assert.equal((await flagged(vehicle.id)).length, 0, "Mark as reviewed clears it")
    assert.ok((await api.audit.list()).some((e) => e.id === shown[0].id && e.action === "DELETED"), "the deletion stays in the Audit Log")
    const del2 = await api.diesel.create(fill(44, odo0 + 2600))
    await api.diesel.remove(del2.id, "Entered twice")
    assert.deepEqual((await flagged(vehicle.id)).map((e) => e.recordId), [del2.id], "a later deletion shows it again — only the new one")
    await api.audit.markReviewed((await flagged(vehicle.id)).map((e) => e.id))
  }
  // A new deletion shows again; reviews survive a data reset.
  const late = await api.diesel.create(fill(42, odo0 + 2700))
  await api.diesel.remove(late.id, "Wrong fuel station")
  assert.equal(await count(), 1)
  await api.admin.resetDemoData()
  assert.equal(await count(), 1)

  // A vehicle edit that changes the customer (edit form, Diesel → Add existing vehicle) is one call with one version:
  // it transfers first, then saves the other fields. It used to refuse itself as someone else's change (4 Nov 2026).
  {
    setRole("OWNER")
    const { withVersions, ConflictError } = await import("@/lib/versions")
    const v = (await api.vehicles.list()).find((x) => x.status === "ACTIVE" && x.assignedCustomerId)!
    const other = (await api.customers.list()).find((c) => c.status === "ACTIVE" && c.id !== v.assignedCustomerId && c.companyCode === v.companyCode)!
    const { id, createdAt, updatedAt, ...data } = v
    void [createdAt]
    const saved = await withVersions({ [id]: updatedAt }, () => api.vehicles.update(id, { ...data, assignedCustomerId: other.id, notes: "moved" }))
    assert.deepEqual([saved.assignedCustomerId, saved.notes], [other.id, "moved"])
    await assert.rejects(withVersions({ [id]: updatedAt }, () => api.vehicles.update(id, { ...data, assignedCustomerId: other.id, notes: "stale" })), (e: unknown) => e instanceof ConflictError, "a stale screen is still refused")
  }

  /* ---------------------------------------------------------------- Odometer edits: persisted, KM follows, cache corrected */
  {
    setRole("OWNER") // the Owner may change any month, so the fills can sit on separate days whatever today is
    const { buildDieselIndex, fillRow } = await import("@/domain/diesel")
    const { readCollection } = await import("@/lib/storage/local-store")
    const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)
    const tpl = { companyCode: "VT", typeCode: vehicle.typeCode, make: "", model: "", year: 0, seats: null, fuelType: "DIESEL", mileageKmpl: 4, ownership: "OWNED", ownerName: null, status: "ACTIVE", odometerKm: 0, defaultDriverId: null, insurance: { provider: "", policyNo: "", validTill: "", premium: 0 }, roadTax: { validTill: "", amount: 0, period: "ANNUAL" }, fitnessValidTill: "", permitValidTill: "", emiAmount: 0, notes: "" }
    const bus = await api.vehicles.create({ ...tpl, regNo: "TN70ODO0001", assignedCustomerId: customerId, assignedSince: day(40) } as never)
    const odoFill = (date: string, odometerKm: number | null) => ({ date, vehicleId: bus.id, customerId, vendorId: station, litres: 50, rate: 95, odometerKm, billNo: "ODO", paymentMode: "CREDIT" as const })
    // 1. Enter readings.
    const a = await api.diesel.create(odoFill(day(30), 1000))
    const b = await api.diesel.create(odoFill(day(20), 1500))
    const c = await api.diesel.create(odoFill(day(10), 2000))
    const cache = async () => (await api.vehicles.get(bus.id))!.odometerKm
    assert.equal(await cache(), 2000, "a new fill raises the vehicle's last known km")
    const km = async () => {
      const ds = { vehicles: await api.vehicles.list(), drivers: [], diesel: await api.diesel.list(), trips: [], customers: await api.customers.list(), assignments: await api.assignments.list() } as never
      const idx = buildDieselIndex(ds)
      const mine = (await api.diesel.list()).filter((e) => e.vehicleId === bus.id)
      return Object.fromEntries(mine.map((e) => [e.id, fillRow(idx, e).kmSince]))
    }
    const mileage = async () => {
      const ds = { vehicles: await api.vehicles.list(), drivers: [], diesel: await api.diesel.list(), trips: [], customers: await api.customers.list(), assignments: await api.assignments.list() } as never
      const idx = buildDieselIndex(ds)
      return Object.fromEntries((await api.diesel.list()).filter((e) => e.vehicleId === bus.id).map((e) => [e.id, fillRow(idx, e).kmpl]))
    }
    assert.deepEqual(await km(), { [a.id]: null, [b.id]: 500, [c.id]: 500 })
    assert.deepEqual(await mileage(), { [a.id]: null, [b.id]: 10, [c.id]: 10 }, "mileage = KM since last fill ÷ litres; first fill —")
    const edit = (e: typeof b, odometerKm: number | null, extra: object = {}) =>
      api.diesel.update(e.id, { date: e.date, vendorId: e.vendorId, litres: e.litres, rate: e.rate, odometerKm, billNo: e.billNo, paymentMode: e.paymentMode, tankerId: e.tankerId, ...extra })
    const before = { a: await api.diesel.get(a.id), c: await api.diesel.get(c.id) }
    // 2–4. Edit the middle reading: the same record, persisted (the stored record, as a reload reads it), no duplicate.
    const edited = await edit(b, 1600, { billNo: "ODO-EDIT" })
    assert.deepEqual([edited.id, edited.odometerKm, edited.billNo], [b.id, 1600, "ODO-EDIT"])
    assert.equal((await api.diesel.get(b.id))!.odometerKm, 1600)
    assert.equal(readCollection("diesel_entries").find((e) => e.id === b.id)!.odometerKm, 1600, "persisted in storage")
    assert.equal(readCollection("diesel_entries").filter((e) => e.vehicleId === bus.id).length, 3, "an edit never creates a record")
    // 5. Dependent KM: this fill and the next one both follow the corrected reading.
    assert.deepEqual(await km(), { [a.id]: null, [b.id]: 600, [c.id]: 400 })
    assert.deepEqual(await mileage(), { [a.id]: null, [b.id]: 12, [c.id]: 8 }, "an edited reading: this fill's and the next fill's mileage follow")
    // 6. The neighbours are untouched.
    assert.deepEqual([await api.diesel.get(a.id), await api.diesel.get(c.id)], [before.a, before.c])
    // 7. Invalid readings are refused, and nothing changes.
    const log0 = await logSize()
    await assert.rejects(edit(edited, 900), /below the previous fill \(1,000 km/)
    await assert.rejects(edit(edited, 2100), /above the next fill \(2,000 km/)
    await assert.rejects(edit(edited, -5), /Enter the odometer reading/)
    await assert.rejects(edit(edited, Number.NaN), /Enter the odometer reading/)
    await assert.rejects(edit(edited, null), /Enter the odometer reading/)
    await assert.rejects(edit(edited, 1700, { date: day(5) }), /above the next fill|below the previous fill/, "a date change is checked too (moved after C at 2,000 km)")
    await assert.rejects(api.diesel.create(odoFill(day(25), 1800)), /above the next fill \(1,600 km/, "a back-dated fill above the next one")
    await assert.rejects(api.diesel.create(odoFill(day(1), null)), /Enter the odometer reading/, "a new fill always has a reading")
    assert.equal((await api.diesel.get(b.id))!.odometerKm, 1600)
    assert.equal(await logSize(), log0, "refused edits leave no audit event")
    // Editing litres recalculates mileage (600 km ÷ 48 L); deleting the earlier fill leaves this one without a previous
    // reading (—), and the later fill is unchanged.
    await edit((await api.diesel.get(b.id))!, 1600, { litres: 48 })
    assert.deepEqual(await mileage(), { [a.id]: null, [b.id]: 12.5, [c.id]: 8 })
    await api.diesel.remove(a.id, "Check: earlier fill removed")
    assert.deepEqual(await mileage(), { [b.id]: null, [c.id]: 8 })
    // The same day reorders by odometer, so it never conflicts.
    const sameDay = await api.diesel.create(odoFill(day(20), 1550))
    // The vehicle's last known km: a typo raises it, its correction lowers it back, a delete takes it to what's left.
    const c2 = await edit((await api.diesel.get(c.id))!, 20000)
    assert.equal(await cache(), 20000)
    await edit(c2, 2050)
    assert.equal(await cache(), 2050, "the corrected typo no longer shows as the vehicle's odometer")
    await api.diesel.remove(c.id, "Entered on the wrong vehicle")
    assert.equal(await cache(), 1600, "back to the highest remaining reading")
    await api.vehicles.update(bus.id, { odometerKm: 5000 }) // entered by hand on the vehicle, above every fill
    await edit((await api.diesel.get(b.id))!, 1650)
    assert.equal(await cache(), 5000, "a reading entered on the vehicle itself is left alone")
    await api.diesel.remove(sameDay.id, "Check fixture")
  }

  console.log("record actions: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
