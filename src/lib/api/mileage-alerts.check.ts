/**
 * Diesel → mileage anomaly alerts (owner, 4 / 5 Dec 2026):  npm run check:mileage-alerts
 * The real API on in-memory demo data (the browser backend), clock fixed at 10 Nov 2026, 10:00 IST. The shared database
 * side (table, RLS, read / resolve history, a refresh) is check:erp-db 12l.
 *   1–3  ±1.5 km/L against the vehicle's rated mileage: 6 / 4 not flagged, 6.5 (exactly +1.5) and 3.5 (exactly −1.5) flagged.
 *   4    an anomalous fill is saved normally (a flag never stops a save).
 *   5–7  the indicators (Diesel total / sidebar / phone tab, customer, vehicle): unread → a count; two vehicles, two customers.
 *   8    reading the alerts (what opening the list does) changes nothing.
 *   9    Mark as read (one, and several at once): out of every count; with none unread left in a scope, a red dot while
 *        unresolved; two alerts on one vehicle count only the unread one; audited (who, when); only Diesel editors may.
 *   10   edits: back within tolerance → cleared (unread or read: the indicator goes; who read it kept); anomalous again →
 *        a new unread flag; a read fill re-saved unchanged stays read; a read fill with a new reading → the read flag
 *        resolved, a new unread one; a deleted fill's flag (read) is cleared.
 *        No rated mileage: the median of ≥ 5 earlier valid fills (HISTORY); fewer → not checked (never invented).
 *   11   the flags persist (read back from storage — the browser's "refresh"), read state included.
 *   12   the Diesel figures are unchanged by the alerts (same fills, amounts, KM and mileage).
 *   +    the AdBlue profiles see no alert; EV fills are never checked.
 */
import assert from "node:assert/strict"
import { loadCheckDemoData, setRole } from "./test-browser"

const NOW = new Date("2026-11-10T04:30:00.000Z").getTime()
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

async function main() {
  const { api } = await import("./index")
  const { alertBadge, checkFill, expectedMileage } = await import("@/domain/mileage-alerts")
  const { previousOdometers, UNALLOCATED } = await import("@/domain/diesel")
  const { readCollection } = await import("@/lib/storage/local-store")
  loadCheckDemoData()
  setRole("OWNER")

  /* ---------------------------------------------------------------- two vehicles (rated 5 km/L), two customers */
  const customers = (await api.customers.list()).filter((c) => c.status === "ACTIVE")
  const [cA, cB] = customers
  let n = 0
  const vehicle = (customerId: string, mileageKmpl = 5, fuelType = "DIESEL") =>
    api.vehicles.create({ regNo: `KA01MA${String(++n).padStart(4, "0")}`, companyCode: "VT", typeCode: "BUS_55", make: "", model: "", year: 0, seats: 55, fuelType, mileageKmpl, ownership: "OWNED", ownerName: null, status: "ACTIVE", odometerKm: 0, assignedCustomerId: customerId, defaultDriverId: null, insurance: { provider: "", policyNo: "", validTill: "", premium: 0 }, roadTax: { validTill: "", amount: 0, period: "ANNUAL" }, fitnessValidTill: "", permitValidTill: "", emiAmount: 0, notes: "", assignedSince: "2026-10-01" } as never)
  const V1 = await vehicle(cA.id)
  const V2 = await vehicle(cB.id)
  const fill = (vehicleId: string, customerId: string, date: string, odometerKm: number, litres: number) =>
    api.diesel.create({ date, vehicleId, customerId, vendorId: "dv_raghuveer", litres, rate: 95, odometerKm, billNo: "MA", paymentMode: "CREDIT" })
  const alerts = () => api.mileageAlerts.list()
  const openOf = async (entryId: string) => (await alerts()).find((a) => a.entryId === entryId && a.status === "OPEN")
  /** Each indicator as shown: the unread count, "•" (a red dot: read, unresolved) or 0 (nothing — never a "0" badge). */
  const counts = async (all?: Awaited<ReturnType<typeof alerts>>) => {
    const list = all ?? (await alerts())
    const show = (scope: { customerId?: string; vehicleId?: string }) => {
      const b = alertBadge(list, scope)
      return b.show === "COUNT" ? b.unread : b.show === "DOT" ? "•" : 0
    }
    return { total: show({}), a: show({ customerId: cA.id }), b: show({ customerId: cB.id }), v1: show({ vehicleId: V1.id }), v2: show({ vehicleId: V2.id }) }
  }
  const statusOf = async (id: string) => (await alerts()).find((a) => a.id === id)!
  const before = await alerts()
  assert.equal(before.length, 0, "no alert for history nobody re-saved (the demo data's fills)")

  /* ---------------------------------------------------------------- 1–4 the ±1.5 rule; saving always succeeds */
  await fill(V1.id, cA.id, "2026-11-01", 10000, 50) // first fill: no mileage
  const f1 = await fill(V1.id, cA.id, "2026-11-02", 10500, 100) // 5.0
  const f2 = await fill(V1.id, cA.id, "2026-11-03", 11100, 100) // 6.0  (+1.0)
  const f3 = await fill(V1.id, cA.id, "2026-11-04", 11750, 100) // 6.5  (+1.5 exactly)
  const f4 = await fill(V1.id, cA.id, "2026-11-05", 12100, 100) // 3.5  (−1.5 exactly)
  const f5 = await fill(V1.id, cA.id, "2026-11-06", 12500, 100) // 4.0  (−1.0)
  for (const f of [f1, f2, f5]) assert.equal(await openOf(f.id), undefined, `${f.date}: within ±1.5 km/L — no alert`)
  const a3 = (await openOf(f3.id))!
  const a4 = (await openOf(f4.id))!
  assert.deepEqual([a3.recordedKmpl, a3.expectedKmpl, a3.basis, a3.customerId, a3.vehicleId], [6.5, 5, "RATED", cA.id, V1.id], "exactly 1.5 km/L above: flagged (rated mileage)")
  assert.deepEqual([a4.recordedKmpl, a4.expectedKmpl], [3.5, 5], "exactly 1.5 km/L below: flagged")
  assert.ok(readCollection("diesel_entries").some((e) => e.id === f3.id) && readCollection("diesel_entries").some((e) => e.id === f4.id), "the anomalous fills are saved normally")
  const ev = (await api.audit.list()).find((e) => e.recordId === f3.id && e.action === "CREATED")!
  assert.match(ev.note ?? "", /6\.5 km\/L is 1\.5 km\/L above the expected 5 km\/L — flagged for review/, "the fill's audit event says why it was flagged")

  /* ---------------------------------------------------------------- 5–7 the three counts */
  await fill(V2.id, cB.id, "2026-11-01", 5000, 50)
  const g1 = await fill(V2.id, cB.id, "2026-11-02", 5800, 100) // 8.0 (+3.0)
  assert.deepEqual(await counts(), { total: 3, a: 2, b: 1, v1: 2, v2: 1 }, "Diesel 3 · customer A 2, B 1 · vehicle 1: 2, vehicle 2: 1 — each unread alert once per count")

  /* ---------------------------------------------------------------- 8 opening the list changes nothing */
  await alerts()
  await alerts()
  assert.deepEqual(await counts(), { total: 3, a: 2, b: 1, v1: 2, v2: 1 }, "reading the alerts again changes nothing")
  assert.ok((await alerts()).every((x) => x.status === "OPEN" && !x.reviewedAt), "…none is marked as read by opening")

  /* ---------------------------------------------------------------- 9 Mark as read */
  for (const r of ["TATA_ADBLUE", "ADBLUE"] as const) {
    setRole(r)
    await assert.rejects(api.mileageAlerts.list(), /can't see Diesel mileage alerts/, `${r}: no alerts (Diesel read-only)`)
    await assert.rejects(api.mileageAlerts.markReviewed([a3.id]), /permission|can't|not allowed/i, `${r}: can't mark as read`)
  }
  setRole("EMPLOYEE")
  assert.equal(await api.mileageAlerts.markReviewed([a3.id]), 1, "the Employee (a Diesel editor) marks one as read")
  assert.equal(await api.mileageAlerts.markReviewed([a3.id]), 0, "…twice is nothing")
  setRole("OWNER")
  assert.deepEqual(await counts(), { total: 2, a: 1, b: 1, v1: 1, v2: 1 }, "read: out of every count; vehicle 1 (one read, one unread) counts only the unread one")
  const r3 = await statusOf(a3.id)
  assert.deepEqual([r3.status, !!r3.reviewedAt, r3.reviewedBy !== null, r3.resolvedAt], ["REVIEWED", true, true, null], "kept as read — who and when — and NOT resolved")
  const rev = (await api.audit.list()).find((e) => e.recordId === a3.id && e.action === "UPDATED")!
  assert.deepEqual([rev.actor.role, rev.note, rev.module], ["EMPLOYEE", "Mileage alert marked as read", "Diesel"], "audited: who and what")
  const ag1 = (await openOf(g1.id))!
  assert.equal(await api.mileageAlerts.markReviewed([a3.id, ag1.id]), 1, "Mark all: several at once (an already-read one is skipped)")
  assert.deepEqual(await counts(), { total: 1, a: 1, b: "•", v1: 1, v2: "•" }, "vehicle 2 and customer B, all read but unresolved: a red dot, no count")

  /* ---------------------------------------------------------------- 10 edits re-check the fill */
  const edit = (f: typeof f1, litres: number) => api.diesel.update(f.id, { date: f.date, vendorId: f.vendorId, litres, rate: f.rate, odometerKm: f.odometerKm, billNo: f.billNo, paymentMode: f.paymentMode, tankerId: undefined }, "Litres corrected")
  await edit(f4, 87.5) // 350 / 87.5 = 4.0 → within
  assert.equal(await openOf(f4.id), undefined, "edited back within ±1.5: the flag is cleared…")
  assert.equal((await statusOf(a4.id)).status, "CLEARED", "…and kept as history (CLEARED)")
  assert.deepEqual(await counts(), { total: "•", a: "•", b: "•", v1: "•", v2: "•" }, "no unread left anywhere: every indicator a red dot (the read flags are unresolved)")
  await edit(f4, 100) // 3.5 again
  const a4b = (await openOf(f4.id))!
  assert.ok(a4b && a4b.id !== a4.id, "anomalous again after an edit: flagged again (a new alert; the cleared one stays)")
  await edit(f3, 100) // same figures: the read flag stands
  assert.equal((await statusOf(a3.id)).status, "REVIEWED", "a read fill re-saved with the same mileage stays read (a dot)")
  assert.equal(await openOf(f3.id), undefined)
  await edit(f3, 98) // 650 / 98 = 6.63 → a new reading
  const r3c = await statusOf(a3.id)
  assert.deepEqual([r3c.status, !!r3c.reviewedAt, !!r3c.resolvedAt], ["CLEARED", true, true], "a read fill with a new anomalous mileage: the read flag is resolved (who read it kept)…")
  const a3b = (await openOf(f3.id))!
  assert.equal(a3b.recordedKmpl, 6.63, "…and the new reading is a new unread flag")
  assert.equal(await api.mileageAlerts.markReviewed([a3b.id]), 1)
  await edit(f3, 130) // 650 / 130 = 5.0 → within
  const r3d = await statusOf(a3b.id)
  assert.deepEqual([r3d.status, !!r3d.reviewedAt, !!r3d.resolvedAt], ["CLEARED", true, true], "a read flag whose fill is corrected: resolved (CLEARED), who / when it was read kept")
  await api.diesel.remove(g1.id, "Entered twice")
  assert.equal((await statusOf(ag1.id)).status, "CLEARED", "a deleted fill's read flag is resolved (its row kept)")
  assert.deepEqual(await counts(), { total: 1, a: 1, b: 0, v1: 1, v2: 0 }, "resolved: no dot, no count — vehicle 2 and customer B show nothing")
  // No rated mileage: the median of at least 5 earlier valid fills; fewer → not checked, never invented.
  assert.deepEqual(expectedMileage({ mileageKmpl: 0 }, [5, 5.2, 4.8, 5.1]), null, "4 earlier fills: no benchmark")
  assert.deepEqual(expectedMileage({ mileageKmpl: 0 }, [5, 5.2, 4.8, 5.1, 4.9]), { kmpl: 5, basis: "HISTORY" }, "5: the median")
  assert.deepEqual(expectedMileage({ mileageKmpl: 4.3 }, [9, 9, 9, 9, 9]), { kmpl: 4.3, basis: "RATED" }, "the rated mileage wins when set")
  const fills = [...[10000, 10500, 11000, 11500, 12000, 12500].map((km, i) => ({ id: `h${i}`, date: `2026-11-0${i + 1}`, odometerKm: km, litres: 100 })), { id: "h6", date: "2026-11-08", odometerKm: 13160, litres: 100 }] as never[]
  const prev = previousOdometers(fills, [])
  assert.deepEqual(checkFill({ fuelType: "DIESEL", mileageKmpl: 0 }, fills, prev, "h6"), { recordedKmpl: 6.6, expectedKmpl: 5, basis: "HISTORY", deviation: 1.6, anomalous: true }, "historical baseline: 6.6 vs a median of 5")
  assert.equal(checkFill({ fuelType: "DIESEL", mileageKmpl: 0 }, fills, prev, "h4"), null, "only 3 earlier valid fills: not checked")
  assert.equal(checkFill({ fuelType: "EV", mileageKmpl: 5 }, fills, prev, "h6"), null, "EV charging (km/kWh) is never checked")

  /* ---------------------------------------------------------------- 11 persisted; 12 Diesel figures unchanged */
  const figures = (await api.diesel.list()).filter((e) => e.vehicleId === V1.id).map((e) => [e.id, e.litres, e.amount, e.odometerKm])
  await api.mileageAlerts.markReviewed([a4b.id])
  const stored = readCollection("mileage_alerts")
  assert.deepEqual(["OPEN", "REVIEWED", "CLEARED"].map((s) => stored.filter((a) => a.status === s).length), [0, 1, 4], "every alert kept (read back as after a refresh): 1 read, 4 cleared")
  assert.deepEqual(await counts(stored), { total: "•", a: "•", b: 0, v1: "•", v2: 0 }, "after a refresh the read state is the same: dots where read but unresolved")
  assert.equal(alertBadge(stored, { customerId: UNALLOCATED }).show, null)
  assert.deepEqual((await api.diesel.list()).filter((e) => e.vehicleId === V1.id).map((e) => [e.id, e.litres, e.amount, e.odometerKm]), figures, "marking as read changes no fill")

  console.log("mileage alerts: ±1.5 km/L (rated mileage, historical median ≥ 5 fills, EV skipped), saves never refused, Diesel / customer / vehicle counts, opening clears nothing, unread count / read dot / resolved nothing, Mark as read one and all (audited, who and when, not resolved), edits re-check (cleared — read ones too, flagged again), deletes, persisted, Diesel figures unchanged, AdBlue profiles none: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
