/**
 * Vehicle Service → Maintenance (owner, 2 Dec 2026; released and archive removed 4 Dec 2026):  npm run check:maintenance
 * The real API on in-memory demo data (the browser backend), clock fixed at 10 Nov 2026, 10:00 IST (October closed for
 * the Employee). The database side (RLS, Storage rules, file queue) is check:maintenance-db; the API through the shared
 * database's engine is check:erp-db.
 *   1. Who may do what — all six roles: the permission, the sidebar and phone drawer, every Maintenance page by direct
 *      URL, the bill actions the screens offer. Dev / Owner: everything; Employee / EMP 1: view, add, edit — never
 *      delete; Tata Adblue / Adblue: nothing.
 *   2. The API as each role: reads, list entries, create, edit and delete refused exactly as above.
 *   3. Bills: base = Σ item prices, tax SGST + CGST (odd paise) and IGST = calculateTax; company from the vehicle's
 *      assignment on the date; Office / No Customer only when chosen and only without a customer; validation.
 *   4. Edit: a financial change needs a reason; names kept after a rename; line ids kept; month lock (Employee vs Owner).
 *   5. Delete (no archive): the bill and its items leave the register, the Monthly Sheet and every total by exactly its
 *      amount; the DELETED event keeps who, when, why and the whole bill; not restorable from the Audit Log; a reason is
 *      required; files can't be added in the browser-only workspace (they live in Storage on the shared database).
 *   6. A back-dated transfer that would move a bill to another customer is refused, naming the bill.
 *   7. Unrelated modules unaffected: Tyre's permissions and records unchanged.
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
  TATA_ADBLUE: { view: false, create: false, edit: false, delete: false },
  ADBLUE: { view: false, create: false, edit: false, delete: false },
}

async function main() {
  const { api } = await import("./index")
  const { can } = await import("@/lib/permissions")
  const { navFor, mobileTabs } = await import("@/components/layout/nav")
  const { gate, LANDING, PROFILE_LANDING } = await import("@/lib/auth/gate")
  const { calculateTax } = await import("@/domain/pricing")
  const { round2, todayISO } = await import("@/lib/format")
  const M = await import("@/domain/maintenance")
  const { readCollection } = await import("@/lib/storage/local-store")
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
  assert.equal(gate("/maintenance-report", { configured: true, signedIn: true, status: "ACTIVE", role: "TATA_ADBLUE" }).action, "redirect", "the AdBlue profiles reach only AdBlue and Diesel anyway")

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
  for (const r of ["DEV", "OWNER", "EMPLOYEE", "EMP1"] as const) {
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
  for (const r of ["TATA_ADBLUE", "ADBLUE"] as const) {
    setRole(r)
    await assert.rejects(api.maintenance.update(made.DEV, base, "x"), /permission|can't|not allowed/i, `${r}: edits no bill`)
    await assert.rejects(api.maintenance.addAttachment(made.DEV, { fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 10 }), /can't add bill files/, `${r}: adds no file`)
  }
  setRole("OWNER")
  assert.equal(readCollection("maintenance_invoices").filter((x) => Object.values(made).includes(x.id)).length, 4, "refused calls changed nothing")

  /* ---------------------------------------------------------------- 3. bills: totals, company, validation */
  const x = (await api.maintenance.list()).find((i) => i.id === made.OWNER)!
  const t = M.invoiceTotals(x)
  const tax = calculateTax(7700.05, 18, true)
  assert.deepEqual(t, { base: 7700.05, cgst: tax.cgst, sgst: tax.sgst, igst: 0, tax: round2(tax.cgst + tax.sgst), total: tax.total }, "base = Σ items; SGST + CGST = calculateTax (odd paise split)")
  assert.equal(round2(t.cgst + t.sgst), round2((7700.05 * 18) / 100), "…the two halves add up to the whole tax")
  const igst = await api.maintenance.create({ ...base, invoiceNo: "VDS/2611", taxType: "IGST", taxRate: 28, items: [{ itemId: oil.id, price: 7800 }, { itemId: brake.id, price: 0 }] })
  assert.deepEqual(M.invoiceTotals(igst), { base: 7800, cgst: 0, sgst: 0, igst: 2184, tax: 2184, total: 9984 }, "IGST in full; a ₹0 item is allowed")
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

  /* ---------------------------------------------------------------- 7. unrelated modules unaffected */
  for (const r of ROLES) for (const a of ["view", "create", "edit", "delete"] as const) assert.equal(can(r, "tyres", a), ["DEV", "OWNER", "EMPLOYEE", "EMP1"].includes(r) && (a !== "delete" || r === "DEV" || r === "OWNER"), `${r} tyres:${a} unchanged`)
  assert.equal(readCollection("tyre_invoices").length, 0, "no Tyre record touched")

  console.log("maintenance: six roles (permissions, sidebar, direct URLs, offered actions, API), bills (totals, company, validation), edits (reasons, names, line ids, month lock), delete only (register, Monthly Sheet and totals, audit, not restorable), files in Storage only, transfer guard, Tyre unaffected: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
