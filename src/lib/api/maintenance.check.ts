/**
 * Vehicle Service → Maintenance (owner, 2 Dec 2026; released and archive removed 4 Dec 2026):  npm run check:maintenance
 * The real API on in-memory demo data (the browser backend), clock fixed at 10 Nov 2026, 10:00 IST (October closed for
 * the Employee). The database side (RLS, Storage rules, file queue) is check:maintenance-db; the API through the shared
 * database's engine is check:erp-db.
 *   1. Who may do what — all six roles: the permission, the sidebar and phone drawer, every Maintenance page by direct
 *      URL, the bill actions the screens offer. Dev / Owner: everything; Employee / EMP 1: view, add, edit — never
 *      delete; Adblue (owner, 6 Dec 2026): view, add, edit — never delete, never the supplier / item lists; Tata
 *      Adblue: nothing (owner, 7 Dec 2026).
 *   2. The API as each role: reads, list entries, create, edit and delete refused exactly as above.
 *   3. Bills: base = Σ item prices, tax SGST + CGST (odd paise) and IGST = calculateTax; company from the vehicle's
 *      assignment on the date; Office / No Customer only when chosen and only without a customer; validation.
 *   4. Edit: a financial change needs a reason; names kept after a rename; line ids kept; month lock (Employee vs Owner).
 *   5. Delete (no archive): the bill and its items leave the register, the Monthly Sheet and every total by exactly its
 *      amount; the DELETED event keeps who, when, why and the whole bill; not restorable from the Audit Log; a reason is
 *      required; files can't be added in the browser-only workspace (they live in Storage on the shared database).
 *   6. A back-dated transfer that would move a bill to another customer is refused, naming the bill.
 *   7. Unrelated modules unaffected: Tyre's permissions and records unchanged.
 *   8. Discount (owner, 5 Dec 2026), after GST: % and ₹, zero / none, invalid and excessive refused, decimals, the
 *      Employee and EMP 1 create and edit one (a change needs a reason, audited), persisted, Monthly Sheet, CSV export.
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

const ROLES = ["DEV", "OWNER", "EMPLOYEE", "EMP1", "TATA_ADBLUE", "ADBLUE"] as const
type R = (typeof ROLES)[number]
const MATRIX: Record<R, { view: boolean; create: boolean; edit: boolean; delete: boolean }> = {
  DEV: { view: true, create: true, edit: true, delete: true },
  OWNER: { view: true, create: true, edit: true, delete: true },
  EMPLOYEE: { view: true, create: true, edit: true, delete: false },
  EMP1: { view: true, create: true, edit: true, delete: false },
  // Owner, 6 / 7 Dec 2026: Adblue views, adds and edits bills — never delete; Tata Adblue has no Maintenance access.
  TATA_ADBLUE: { view: false, create: false, edit: false, delete: false },
  ADBLUE: { view: true, create: true, edit: true, delete: false },
}

async function main() {
  const { api } = await import("./index")
  const { can } = await import("@/lib/permissions")
  const { navFor, mobileTabs } = await import("@/components/layout/nav")
  const { gate, LANDING, PROFILE_LANDING } = await import("@/lib/auth/gate")
  const { calculateTax } = await import("@/domain/pricing")
  const { round2, todayISO } = await import("@/lib/format")
  const M = await import("@/domain/maintenance")
  const { readCollection, readAuditEvents } = await import("@/lib/storage/local-store")
  type Input = import("@/domain/maintenance").MaintenanceInvoiceInput
  assert.equal(todayISO(), "2026-11-10")
  loadCheckDemoData()

  /* ---------------------------------------------------------------- 1. who may do what */
  const pages = ["/maintenance", "/maintenance/monthly-sheet", "/maintenance/mnt_x", "/maintenance/mnt_x?from=sheet"]
  for (const r of ROLES) {
    const m = MATRIX[r]
    assert.deepEqual({ view: can(r, "maintenance"), create: can(r, "maintenance", "create"), edit: can(r, "maintenance", "edit"), delete: can(r, "maintenance", "delete") }, m, `${r}: Maintenance permissions`)
    assert.equal(navFor(r).some((i) => i.href === "/maintenance"), m.view, `${r}: Maintenance in the sidebar / phone drawer ${m.view ? "shown" : "hidden"}`)
    assert.ok(!mobileTabs(r).some((i) => i.href === "/maintenance"), `${r}: never a phone tab`)
    const state = { configured: true, signedIn: true, status: "ACTIVE" as const, role: r }
    const home = r === "TATA_ADBLUE" || r === "ADBLUE" ? PROFILE_LANDING : LANDING
    for (const p of pages) assert.deepEqual(gate(p, state), m.view ? { action: "allow" } : { action: "redirect", to: home }, `${r}: ${p} by direct URL`)
    assert.deepEqual(M.invoiceActions((a) => can(r, "maintenance", a)), { edit: m.edit, delete: m.delete, removeAttachment: m.delete }, `${r}: the bill actions the screens offer`)
  }
  for (const r of ["TATA_ADBLUE", "ADBLUE"] as const) {
    const st = { configured: true, signedIn: true, status: "ACTIVE" as const, role: r }
    assert.equal(gate("/maintenance-report", st).action, "redirect", `${r}: a look-alike path is still refused`)
    assert.equal(gate("/maintenance/../settings", st).action, "redirect", `${r}: no way out of /maintenance`)
    for (const p of ["/emi", "/emi-notifications", "/emi/emi_1", "/tyre", "/payments"]) assert.equal(gate(p, st).action, "redirect", `${r}: ${p} still refused (EMI: Dev only)`)
    const sidebar = r === "ADBLUE" ? ["/adblue", "/diesel", "/maintenance"] : ["/adblue", "/diesel"]
    assert.deepEqual(navFor(r).map((i) => i.href), sidebar, `${r}: the sidebar — ${sidebar.join(", ")}`)
  }

  /* ---------------------------------------------------------------- data: lists, a vehicle with a customer, one without */
  setRole("OWNER")
  const vehicles = await api.vehicles.list()
  const fills = await api.diesel.list()
  const assignments = await api.assignments.list()
  const open = (vId: string) => assignments.find((a) => a.vehicleId === vId && a.endDate === null)
  const V = vehicles.find((v) => v.status === "ACTIVE" && open(v.id)?.customerId && open(v.id)!.startDate <= "2026-10-01" && !fills.some((e) => e.vehicleId === v.id && e.date >= "2026-11-01"))!
  const C = open(V.id)!.customerId!
  const sup = await api.maintenanceMasters.create({ kind: "SUPPLIER", name: "  Sri Murugan   Auto Works " })
  assert.equal(sup.name, "Sri Murugan Auto Works", "list names are cleaned")
  await assert.rejects(api.maintenanceMasters.create({ kind: "SUPPLIER", name: "sri murugan auto works" }), /already exists/, "list names unique (spaces / case ignored)")
  const oil = await api.maintenanceMasters.create({ kind: "ITEM", name: "Engine oil change" })
  const brake = await api.maintenanceMasters.create({ kind: "ITEM", name: "Brake pads" })
  const base: Input = { invoiceNo: "0452", date: "2026-11-05", vehicleId: V.id, supplierId: sup.id, serviceKm: 148250, taxType: "CGST_SGST", taxRate: 18, items: [{ itemId: oil.id, price: 4500.05 }, { itemId: brake.id, price: 3200 }], remarks: "Periodic service" }

  /* ---------------------------------------------------------------- 2. the API as each role */
  for (const r of ROLES) {
    setRole(r)
    const m = MATRIX[r]
    if (m.view) assert.ok(Array.isArray(await api.maintenance.list()) && Array.isArray(await api.maintenanceMasters.list()), `${r}: reads bills and lists`)
    else {
      await assert.rejects(api.maintenance.list(), /can't open Maintenance/, `${r}: no bills`)
      await assert.rejects(api.maintenanceMasters.list(), /can't open Maintenance/, `${r}: no lists`)
      await assert.rejects(api.maintenance.create({ ...base, invoiceNo: `X-${r}` }), /permission|can't|not allowed/i, `${r}: creates no bill`)
      await assert.rejects(api.maintenanceMasters.create({ kind: "ITEM", name: `Nope ${r}` }), /permission|can't|not allowed/i, `${r}: adds no list entry`)
    }
  }
  const made: Record<string, string> = {}
  for (const r of ["DEV", "OWNER", "EMPLOYEE", "EMP1", "ADBLUE"] as const) {
    setRole(r)
    const x = await api.maintenance.create({ ...base, invoiceNo: `BY-${r}` })
    made[r] = x.id
    const edited = await api.maintenance.update(x.id, { ...base, invoiceNo: `BY-${r}`, remarks: `Checked by ${r}`, items: x.items.map((i) => ({ id: i.id, itemId: i.itemId, price: i.price })) })
    assert.equal(edited.remarks, `Checked by ${r}`, `${r}: creates and edits a bill`)
  }
  for (const r of ["EMPLOYEE", "EMP1", "TATA_ADBLUE", "ADBLUE"] as const) {
    setRole(r)
    await assert.rejects(api.maintenance.remove(made.DEV, "Not allowed"), /permission|can't|not allowed/i, `${r}: deletes no bill`)
    await assert.rejects(api.maintenance.removeAttachment(made.DEV, "mna_x", "Not allowed"), /permission|can't|not allowed/i, `${r}: removes no file`)
  }
  // The AdBlue profiles: Adblue edits any bill (shown above) and adds suppliers / items (owner, 8 Dec 2026), but never
  // renames, archives or restores one; Tata Adblue is refused every Maintenance call (no permission).
  setRole("TATA_ADBLUE")
  await assert.rejects(api.maintenanceMasters.create({ kind: "SUPPLIER", name: "New TATA_ADBLUE" }), /can't/, "TATA_ADBLUE: adds a supplier — refused")
  await assert.rejects(api.maintenanceMasters.list(), /can't open Maintenance/, "TATA_ADBLUE: reads no list")
  setRole("ADBLUE")
  const adbSup = await api.maintenanceMasters.create({ kind: "SUPPLIER", name: "Adblue Garage" })
  const adbItem = await api.maintenanceMasters.create({ kind: "ITEM", name: "Clutch plate" })
  await assert.rejects(api.maintenanceMasters.create({ kind: "ITEM", name: " clutch  PLATE" }), /already exists/, "ADBLUE: names still unique")
  assert.ok((await api.maintenanceMasters.list()).some((m) => m.id === adbSup.id && m.status === "ACTIVE"), "ADBLUE: its new supplier is in the list")
  const adbBill = await api.maintenance.create({ ...base, invoiceNo: "ADB-NEW", supplierId: adbSup.id, items: [{ itemId: adbItem.id, price: 900 }] })
  assert.deepEqual([adbBill.supplierName, adbBill.items.map((i) => i.itemName)], ["Adblue Garage", ["Clutch plate"]], "ADBLUE: uses its new supplier and item on a bill")
  const adbEdit = await api.maintenance.update(adbBill.id, { ...base, invoiceNo: "ADB-NEW", supplierId: sup.id, items: [...adbBill.items.map((i) => ({ id: i.id, itemId: i.itemId, price: i.price })), { itemId: oil.id, price: 100 }] }, "Added the oil change")
  assert.equal(adbEdit.items.length, 2, "ADBLUE: picks existing entries when editing a bill")
  assert.ok(readAuditEvents().some((e) => e.action === "CREATED" && e.recordId === adbSup.id && e.actor.role === "ADBLUE"), "ADBLUE: the new supplier is audited as Adblue")
  for (const r of ["TATA_ADBLUE", "ADBLUE"] as const) {
    setRole(r)
    for (const [what, call] of [
      ["renames an item", () => api.maintenanceMasters.update(oil.id, { name: `Renamed ${r}` })],
      ["renames its own supplier", () => api.maintenanceMasters.update(adbSup.id, { name: `Renamed ${r}` })],
      ["archives an item", () => api.maintenanceMasters.archive(oil.id)],
      ["restores an item", () => api.maintenanceMasters.restore(oil.id)],
    ] as const)
      await assert.rejects(call(), r === "ADBLUE" ? /can't rename, archive or restore Maintenance suppliers/ : /can't/, `${r}: ${what} — refused`)
  }
  setRole("TATA_ADBLUE")
  await assert.rejects(api.maintenance.update(made.DEV, { ...base, invoiceNo: "BY-DEV", items: [] }, "x"), /can't/, "Tata Adblue: edits no bill")
  await assert.rejects(api.maintenance.addAttachment(made.DEV, { fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 10 }), /can't/, "…adds no file")
  await assert.rejects(api.maintenance.confirmAttachment(made.DEV, "mna_x"), /can't/, "…confirms no file")
  setRole("ADBLUE")
  await assert.rejects(api.maintenance.addAttachment(made.ADBLUE, { fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 10 }), /shared database's file storage/, "Adblue may add files — on the shared database (Storage)")
  setRole("OWNER")
  assert.equal(readCollection("maintenance_invoices").filter((x) => Object.values(made).includes(x.id)).length, 5, "refused calls changed nothing")
  await api.maintenance.remove(adbBill.id, "Check bill") // (the Owner removes Adblue's check bill: the tests below count bills)
  assert.deepEqual(readCollection("maintenance_masters").map((x) => `${x.name} ${x.status}`).sort(), ["Adblue Garage ACTIVE", "Brake pads ACTIVE", "Clutch plate ACTIVE", "Engine oil change ACTIVE", "Sri Murugan Auto Works ACTIVE"], "the lists: only Adblue's two additions — nothing renamed, archived or restored by the AdBlue profiles")

  /* ---------------------------------------------------------------- 3. bills: totals, company, validation */
  const x = (await api.maintenance.list()).find((i) => i.id === made.OWNER)!
  const t = M.invoiceTotals(x)
  const tax = calculateTax(7700.05, 18, true)
  assert.deepEqual(t, { base: 7700.05, cgst: tax.cgst, sgst: tax.sgst, igst: 0, tax: round2(tax.cgst + tax.sgst), beforeDiscount: tax.total, discount: 0, total: tax.total }, "base = Σ items; SGST + CGST = calculateTax (odd paise split); no discount")
  assert.equal(round2(t.cgst + t.sgst), round2((7700.05 * 18) / 100), "…the two halves add up to the whole tax")
  const igst = await api.maintenance.create({ ...base, invoiceNo: "VDS/2611", taxType: "IGST", taxRate: 28, items: [{ itemId: oil.id, price: 7800 }, { itemId: brake.id, price: 0 }] })
  assert.deepEqual(M.invoiceTotals(igst), { base: 7800, cgst: 0, sgst: 0, igst: 2184, tax: 2184, beforeDiscount: 9984, discount: 0, total: 9984 }, "IGST in full; a ₹0 item is allowed")
  assert.deepEqual([x.customerId, x.office, x.supplierName, x.items.map((i) => i.itemName)], [C, false, "Sri Murugan Auto Works", ["Engine oil change", "Brake pads"]], "company from the assignment on the date; names copied")
  await assert.rejects(api.maintenance.create({ ...base, office: true }), /can't be recorded as Office/, "Office refused while the vehicle has a customer")
  await assert.rejects(api.maintenance.create({ ...base, date: "2026-11-11" }), /future/, "no future date")
  await assert.rejects(api.maintenance.create({ ...base, items: [] }), /at least one maintenance item/, "at least one item")
  await assert.rejects(api.maintenance.create({ ...base, items: [{ itemId: oil.id, price: 10.005 }] }), /up to 2 decimals/, "prices in rupees and paise")
  await assert.rejects(api.maintenance.create({ ...base, serviceKm: 12.5 }), /whole kilometres/, "Service KM is whole km")
  await assert.rejects(api.maintenance.create({ ...base, taxRate: 101 }), /more than 100%/, "tax rate ≤ 100%")
  await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "  " }), /invoice number/, "invoice number required")
  await api.maintenanceMasters.archive(brake.id)
  await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "NEW-1" }), /archived/, "an archived item is refused on a new bill")
  const keepArchived = await api.maintenance.update(x.id, { ...base, invoiceNo: "BY-OWNER", items: x.items.map((i) => ({ id: i.id, itemId: i.itemId, price: i.price })) })
  assert.equal(keepArchived.items.length, 2, "…but a bill that already uses it keeps it")
  await api.maintenanceMasters.restore(brake.id)

  /* ---------------------------------------------------------------- 4. edit: reasons, names, line ids, month lock */
  await api.maintenanceMasters.update(sup.id, { name: "Sri Murugan Motors" })
  await api.maintenanceMasters.update(oil.id, { name: "Engine oil (5W-30)" })
  const lines = (b: typeof x) => b.items.map((i) => ({ id: i.id, itemId: i.itemId, price: i.price }))
  await assert.rejects(api.maintenance.update(x.id, { ...base, invoiceNo: "BY-OWNER", items: [...lines(x).slice(0, 1), { ...lines(x)[1], price: 3000 }] }), /reason for changing the items/, "a price change needs a reason")
  await assert.rejects(api.maintenance.update(x.id, { ...base, invoiceNo: "BY-OWNER", serviceKm: 150000, items: lines(x) }, "ok"), /reason for changing the Service KM/, "…of at least 3 characters")
  const e1 = await api.maintenance.update(x.id, { ...base, invoiceNo: "BY-OWNER", items: [...lines(x).slice(0, 1), { ...lines(x)[1], price: 3000 }] }, "Discount on the bill")
  assert.deepEqual([e1.supplierName, e1.items[0].itemName, e1.items.map((i) => i.id)], ["Sri Murugan Auto Works", "Engine oil change", x.items.map((i) => i.id)], "a rename never changes a saved bill; kept lines keep their ids")
  const ev = (await api.audit.list()).find((e) => e.recordId === x.id && e.action === "UPDATED" && e.reason === "Discount on the bill")!
  assert.ok(ev && ev.module === "Maintenance" && ev.recordType === "Maintenance invoice", "the edit is audited with its reason")
  // Month lock: October is closed for the Employee (not for the Owner).
  setRole("OWNER")
  const oct = await api.maintenance.create({ ...base, invoiceNo: "OCT-1", date: "2026-10-20" })
  setRole("EMPLOYEE")
  await assert.rejects(api.maintenance.update(oct.id, { ...base, invoiceNo: "OCT-1", date: "2026-10-20", remarks: "late", items: lines(oct) }), /locked|closed/i, "Employee: a closed month's bill can't be edited")
  await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "OCT-2", date: "2026-10-21" }), /locked|closed/i, "…nor a new one added there")
  setRole("OWNER")
  assert.equal((await api.maintenance.update(oct.id, { ...base, invoiceNo: "OCT-1", date: "2026-10-20", remarks: "Owner note", items: lines(oct) })).remarks, "Owner note", "the Owner changes any month")

  /* ---------------------------------------------------------------- 5. delete — the only way a bill goes */
  const views = async () => (await api.maintenance.list()).map((b): import("@/domain/maintenance").MaintenanceView => ({ ...b, regNo: V.regNo, vehicleType: "", company: "", supplierNow: null, totals: M.invoiceTotals(b) }))
  const novTotal = async () => M.sumTotals(M.monthInvoices(await views(), "2026-11", M.NO_FILTERS).map((v) => v.totals)).total
  const before = await novTotal()
  const gone = (await api.maintenance.list()).find((b) => b.id === made.EMPLOYEE)!
  await assert.rejects(api.maintenance.remove(gone.id, ""), /reason/i, "a deletion needs a reason")
  setRole("DEV")
  await api.maintenance.remove(gone.id, "Entered twice")
  setRole("OWNER")
  assert.ok(!(await api.maintenance.list()).some((b) => b.id === gone.id), "the bill (with its items and file records) is gone")
  assert.ok(!(await views()).some((v) => v.id === gone.id) && !M.monthInvoices(await views(), "2026-11", M.NO_FILTERS).some((v) => v.id === gone.id), "…from the register and the Monthly Sheet")
  assert.equal(round2(before - (await novTotal())), M.invoiceTotals(gone).total, "…and every total, by exactly its amount")
  const del = (await api.audit.list()).find((e) => e.recordId === gone.id && e.action === "DELETED")!
  assert.deepEqual([del.actor.role, del.reason, (del.before as { items: unknown[] }).items.length, typeof del.at], ["DEV", "Entered twice", 2, "string"], "the DELETED event keeps who, why, when and the whole bill")
  const row = (await api.audit.page({ recordId: gone.id })).rows.find((e) => e.action === "DELETED")!
  assert.equal(row.restorableType, false, "not restorable from the Audit Log (its files are gone)")
  await api.maintenance.remove(gone.id, "Again") // repeating finds nothing and records nothing
  assert.equal((await api.audit.list()).filter((e) => e.recordId === gone.id && e.action === "DELETED").length, 1)
  await assert.rejects(api.maintenance.addAttachment(made.OWNER, { fileName: "bill.pdf", mimeType: "application/pdf", sizeBytes: 1000 }), /shared database's file storage/, "files live in Storage: not in the browser-only workspace")

  /* ---------------------------------------------------------------- 6. a transfer never moves a bill */
  const other = (await api.customers.list()).find((c) => c.id !== C && c.status === "ACTIVE")!
  await assert.rejects(api.vehicles.transfer(V.id, other.id, "2026-11-01", "Back-dated"), /Maintenance bill on 05-11-2026/, "a back-dated transfer that would move a bill is refused, naming it")
  assert.equal((await api.maintenance.list()).find((b) => b.id === x.id)!.customerId, C, "…and the bill stays with its customer")

  /* ---------------------------------------------------------------- 8. discount (owner, 5 Dec 2026): taken off AFTER GST */
  {
    const { forgetCached } = await import("@/lib/storage/local-store")
    const { buildBusinessTables } = await import("@/lib/backup/business-export")
    const twenty = [{ itemId: oil.id, price: 15000 }, { itemId: brake.id, price: 5000 }] // subtotal ₹20,000, 18% GST
    const stored = (id: string) => {
      forgetCached(["maintenance_invoices"]) // as after a page refresh: straight from storage
      return readCollection("maintenance_invoices").find((b) => b.id === id)!
    }
    // The Employee: 10% → ₹2,000 off ₹23,600 (GST stays on the full ₹20,000).
    setRole("EMPLOYEE")
    const pct = await api.maintenance.create({ ...base, invoiceNo: "DISC-PCT", items: twenty, discountType: "PERCENT", discountValue: 10 })
    assert.deepEqual(M.invoiceTotals(pct), { base: 20000, cgst: 1800, sgst: 1800, igst: 0, tax: 3600, beforeDiscount: 23600, discount: 2000, total: 21600 }, "10% of ₹20,000 = ₹2,000, after GST: ₹23,600 − ₹2,000 = ₹21,600")
    assert.deepEqual([pct.discountType, pct.discountValue, pct.discountAmount], ["PERCENT", 10, 2000], "the Employee creates a bill with a discount: type, value and ₹ amount stored")
    // EMP 1: a fixed ₹2,000.
    setRole("EMP1")
    const amt = await api.maintenance.create({ ...base, invoiceNo: "DISC-AMT", items: twenty, discountType: "AMOUNT", discountValue: 2000 })
    assert.deepEqual([amt.discountType, amt.discountValue, amt.discountAmount, M.invoiceTotals(amt).total, M.invoiceTotals(amt).tax], ["AMOUNT", 2000, 2000, 21600, 3600], "EMP 1: fixed ₹2,000 — the taxable amount and GST unchanged")
    // Zero / none.
    const zero = await api.maintenance.create({ ...base, invoiceNo: "DISC-0", items: twenty, discountType: "PERCENT", discountValue: 0 })
    assert.deepEqual([zero.discountType, zero.discountValue, zero.discountAmount, M.invoiceTotals(zero).total], [null, 0, 0, 23600], "a 0 discount = no discount")
    const none = await api.maintenance.create({ ...base, invoiceNo: "DISC-NONE", items: twenty })
    assert.deepEqual([none.discountType, none.discountAmount, M.invoiceTotals(none).total], [null, 0, 23600], "no discount by default")
    // Invalid and excessive.
    await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "DISC-NEG", items: twenty, discountType: "AMOUNT", discountValue: -1 }), /0 or more/, "never negative")
    await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "DISC-101", items: twenty, discountType: "PERCENT", discountValue: 100.01 }), /more than 100%/, "a percentage at most 100%")
    await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "DISC-BIG", items: twenty, discountType: "AMOUNT", discountValue: 23600.01 }), /can't be more than the invoice total before discount \(₹23,600\.00\)/, "never more than the total before discount")
    await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "DISC-3DP", items: twenty, discountType: "AMOUNT", discountValue: 10.005 }), /up to 2 decimals/, "₹ and paise only")
    await assert.rejects(api.maintenance.create({ ...base, invoiceNo: "DISC-TYPE", items: twenty, discountType: "HALF" as never, discountValue: 5 }), /percentage or a fixed-amount/, "a known discount type")
    const full = await api.maintenance.create({ ...base, invoiceNo: "DISC-ALL", items: twenty, discountType: "AMOUNT", discountValue: 23600 })
    assert.equal(M.invoiceTotals(full).total, 0, "the whole total may be discounted (₹0 — never below)")
    // Decimals and rounding: ₹999.99 at 18% = ₹179.9982 → ₹180.00 GST; 12.5% = ₹124.99875 → ₹125.00 (half away from zero).
    const dec = await api.maintenance.create({ ...base, invoiceNo: "DISC-DEC", items: [{ itemId: oil.id, price: 999.99 }], discountType: "PERCENT", discountValue: 12.5 })
    assert.deepEqual([M.invoiceTotals(dec).tax, M.invoiceTotals(dec).beforeDiscount, dec.discountAmount, M.invoiceTotals(dec).total], [180, 1179.99, 125, 1054.99], "decimals: exact paise, round2")
    // Editing a bill that has a discount (the Employee): a discount change is a money change — it needs a reason.
    setRole("EMPLOYEE")
    const keep = (b: typeof pct) => b.items.map((i) => ({ id: i.id, itemId: i.itemId, price: i.price }))
    const sameDiscount = await api.maintenance.update(pct.id, { ...base, invoiceNo: "DISC-PCT", items: keep(pct), discountType: "PERCENT", discountValue: 10, remarks: "Rechecked" })
    assert.deepEqual([sameDiscount.discountType, sameDiscount.discountValue, sameDiscount.discountAmount, sameDiscount.remarks], ["PERCENT", 10, 2000, "Rechecked"], "an edit that keeps the discount keeps it (no reason needed)")
    await assert.rejects(api.maintenance.update(pct.id, { ...base, invoiceNo: "DISC-PCT", items: keep(pct), discountType: "PERCENT", discountValue: 15 }), /reason for changing the discount/, "changing the discount needs a reason")
    const pct15 = await api.maintenance.update(pct.id, { ...base, invoiceNo: "DISC-PCT", items: keep(pct), discountType: "PERCENT", discountValue: 15 }, "Workshop agreed 15%")
    assert.deepEqual([pct15.discountAmount, M.invoiceTotals(pct15).total], [3000, 20600], "15%: ₹3,000 off → ₹20,600")
    const evD = (await api.audit.list()).find((e) => e.recordId === pct.id && e.reason === "Workshop agreed 15%")!
    assert.deepEqual(evD.changes.filter((c) => c.field.startsWith("discount")).map((c) => [c.field, c.before, c.after]), [["discountValue", 10, 15], ["discountAmount", 2000, 3000]], "audited: previous and new discount")
    setRole("EMP1")
    const toAmount = await api.maintenance.update(amt.id, { ...base, invoiceNo: "DISC-AMT", items: keep(amt), discountType: "AMOUNT", discountValue: 1500.5 }, "Corrected discount")
    assert.deepEqual([toAmount.discountAmount, M.invoiceTotals(toAmount).total], [1500.5, 22099.5], "EMP 1 edits the discount")
    const removed = await api.maintenance.update(amt.id, { ...base, invoiceNo: "DISC-AMT", items: keep(amt), discountType: null, discountValue: 0 }, "No discount after all")
    assert.deepEqual([removed.discountType, removed.discountAmount, M.invoiceTotals(removed).total], [null, 0, 23600], "a discount removed by an edit")
    // EMP 1 and the Employee still can't delete.
    for (const r of ["EMPLOYEE", "EMP1"] as const) {
      setRole(r)
      await assert.rejects(api.maintenance.remove(pct.id, "Not allowed"), /permission|can't|not allowed/i, `${r}: deletes no bill (with a discount either)`)
    }
    // Persistence (a refresh), the Monthly Sheet's totals and the CSV export.
    setRole("OWNER")
    const p2 = stored(pct.id)
    assert.deepEqual([p2.discountType, p2.discountValue, p2.discountAmount, M.invoiceTotals(p2).total], ["PERCENT", 15, 3000, 20600], "read back from storage: the same discount and total")
    const views = [pct15, removed, dec].map((b) => ({ ...b, totals: M.invoiceTotals(b) })) as never as import("@/domain/maintenance").MaintenanceView[]
    const sheet = M.sumTotals(views.map((v) => v.totals))
    assert.deepEqual([sheet.discount, sheet.total], [3125, round2(20600 + 23600 + 1054.99)], "Monthly Sheet / spend totals: Σ discounts and Σ discounted totals")
    const tables = buildBusinessTables(await api.admin.businessData(), todayISO())
    const csv = tables.find((tb) => tb.file === "vehicle-service/maintenance-bills.csv")!
    const row = (inv: string) => Object.fromEntries(csv.columns.map((c, i) => [c, csv.rows.find((r) => r[csv.columns.indexOf("Invoice")] === inv)![i]]))
    assert.deepEqual(
      [row("DISC-PCT")["Base"], row("DISC-PCT")["Tax"], row("DISC-PCT")["Total Before Discount"], row("DISC-PCT")["Discount Type"], row("DISC-PCT")["Discount Value"], row("DISC-PCT")["Discount Amount"], row("DISC-PCT")["Total"]],
      [20000, 3600, 23600, "Percentage", 15, 3000, 20600],
      "the export: taxable amount, GST, total before discount, discount type / value / ₹, final total"
    )
    assert.deepEqual([row("DISC-NONE")["Discount Type"], row("DISC-NONE")["Discount Amount"], row("DISC-NONE")["Total"]], ["", 0, 23600])
    // A bill saved before discounts existed (no discount fields): unchanged.
    const old = { ...none, discountType: undefined, discountValue: undefined, discountAmount: undefined }
    assert.deepEqual(M.invoiceTotals(old), M.invoiceTotals(none), "an existing bill without discount fields: totals unchanged")
  }

  /* ---------------------------------------------------------------- 7. unrelated modules unaffected */
  for (const r of ROLES) for (const a of ["view", "create", "edit", "delete"] as const) assert.equal(can(r, "tyres", a), ["DEV", "OWNER", "EMPLOYEE", "EMP1"].includes(r) && (a !== "delete" || r === "DEV" || r === "OWNER"), `${r} tyres:${a} unchanged`)
  assert.equal(readCollection("tyre_invoices").length, 0, "no Tyre record touched")

  console.log("maintenance: six roles (permissions, sidebar, direct URLs, offered actions, API), bills (totals, company, validation), edits (reasons, names, line ids, month lock), delete only (register, Monthly Sheet and totals, audit, not restorable), files in Storage only, transfer guard, discounts after GST (%, ₹, zero, limits, rounding, edits, export), Tyre unaffected: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
