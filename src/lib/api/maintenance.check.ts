/**
 * Maintenance invoices — archive, restore and permanent deletion (owner, 2 Dec 2026):  npm run check:maintenance
 * The GUI prototype's store and the domain rules its screens use (no database, no Storage), as every role:
 *   1. visibility — the actions each role is offered on an active and on an archived invoice (`invoiceActions`, which the
 *      register and the invoice page render exactly);
 *   2. archive / restore change only the status: the invoice's data, items and attachments are untouched;
 *   3. archived invoices leave the register, the Monthly Sheet and every total, and are listed under Archived;
 *   4. permissions in the store: Maintenance is DEV ONLY for now (owner, 3 Dec 2026) — Dev adds, edits, archives,
 *      restores and permanently deletes (with a reason); the Owner, Employee, EMP 1 and the AdBlue profiles nothing; an
 *      archived invoice is never edited and loses no file;
 *   5. every archive, restore and deletion keeps its reason.
 */
import assert from "node:assert/strict"
import { setRole } from "./test-browser"

async function main() {
  const { can } = await import("@/lib/permissions")
  const { round2 } = await import("@/lib/format")
  const M = await import("@/domain/maintenance")
  const { prototype } = await import("@/features/maintenance/prototype-store")
  type Invoice = import("@/domain/maintenance").MaintenanceInvoice
  const ROLES = ["DEV", "OWNER", "EMPLOYEE", "EMP1", "TATA_ADBLUE", "ADBLUE"] as const

  /* ---------------------------------------------------------------- 1. visibility per role */
  const none = { edit: false, archive: false, restore: false, delete: false, removeAttachment: false }
  const expected: Record<(typeof ROLES)[number], { active: typeof none; archived: typeof none }> = {
    DEV: { active: { edit: true, archive: true, restore: false, delete: true, removeAttachment: true }, archived: { ...none, restore: true, delete: true } },
    OWNER: { active: none, archived: none },
    EMPLOYEE: { active: none, archived: none },
    EMP1: { active: none, archived: none },
    TATA_ADBLUE: { active: none, archived: none },
    ADBLUE: { active: none, archived: none },
  }
  for (const r of ROLES) {
    const may = (status: Invoice["status"]) => M.invoiceActions({ status }, (a) => can(r, "maintenance", a))
    assert.deepEqual({ active: may("ACTIVE"), archived: may("ARCHIVED") }, expected[r], `${r}: actions offered on active / archived invoices`)
    assert.equal(can(r, "maintenance"), r === "DEV", `${r}: sees Maintenance (and its Archived view) — Dev only`)
  }

  /* ---------------------------------------------------------------- 2. archive / restore change only the status */
  const seeded = prototype.invoices()
  assert.equal(seeded.filter((i) => i.status === "ARCHIVED").length, 1, "the sample data has one archived invoice")
  assert.ok(seeded.every((i) => (i.status === "ARCHIVED") === (i.archivedAt !== null && i.archiveReason !== null)), "archivedAt / archiveReason exactly while archived")
  const x = seeded.find((i) => i.status === "ACTIVE" && i.attachments.length >= 2)!
  const without = (i: Invoice, keys: string[]) => Object.fromEntries(Object.entries(i).filter(([k]) => !keys.includes(k)))
  /** Everything but the status fields: what archive / restore must never change. */
  const data = (i: Invoice) => without(i, ["status", "archivedAt", "archiveReason", "updatedAt"])
  assert.throws(() => M.archiveInvoice(x, "", "2026-12-02T10:00:00Z"), /Enter the reason for archiving/, "archive needs a reason")
  assert.throws(() => M.archiveInvoice(x, "  ab  ", "2026-12-02T10:00:00Z"), /at least 3 characters/, "…of at least 3 characters")
  const a = M.archiveInvoice(x, "  Entered twice  ", "2026-12-02T10:00:00Z")
  assert.deepEqual([a.status, a.archivedAt, a.archiveReason], ["ARCHIVED", "2026-12-02T10:00:00Z", "Entered twice"], "archived, when and why (trimmed)")
  assert.deepEqual(data(a), data(x), "archiving changes no invoice data, item or attachment")
  assert.throws(() => M.archiveInvoice(a, "Again", "2026-12-02T10:01:00Z"), /already archived/)
  assert.throws(() => M.restoreInvoice(a, "", "2026-12-02T10:02:00Z"), /Enter the reason for restoring/, "restore needs a reason")
  const back = M.restoreInvoice(a, "Genuine bill", "2026-12-02T10:02:00Z")
  assert.deepEqual([back.status, back.archivedAt, back.archiveReason], ["ACTIVE", null, null])
  assert.deepEqual(data(back), data(x), "restoring returns the invoice exactly as it was")
  assert.throws(() => M.restoreInvoice(x, "Nothing to restore", "2026-12-02T10:03:00Z"), /not archived/)

  /* ---------------------------------------------------------------- 3. registers, sheet and totals */
  const view = (i: Invoice): import("@/domain/maintenance").MaintenanceView => ({ ...i, regNo: i.vehicleId, vehicleType: "", company: i.customerId ?? "", supplierNow: null, totals: M.invoiceTotals(i) })
  const month = x.date.slice(0, 7)
  const monthTotal = (list: Invoice[]) => M.sumTotals(M.monthInvoices(list.map(view), month, M.NO_FILTERS).map((v) => v.totals)).total
  const before = monthTotal(seeded)
  const withArchived = seeded.map((i) => (i.id === x.id ? a : i))
  assert.ok(!M.monthInvoices(withArchived.map(view), month, M.NO_FILTERS).some((v) => v.id === x.id), "an archived invoice leaves the register and the Monthly Sheet")
  assert.equal(round2(before - monthTotal(withArchived)), M.invoiceTotals(x).total, "…and every total, by exactly its amount")
  const archivedList = M.archivedInvoices(withArchived.map(view), M.NO_FILTERS)
  assert.deepEqual(archivedList.map((v) => v.id).sort(), [x.id, seeded.find((i) => i.status === "ARCHIVED")!.id].sort(), "Archived lists every archived invoice, any month")
  assert.ok(archivedList.every((v, n) => n === 0 || archivedList[n - 1].date >= v.date), "…newest invoice date first")
  assert.deepEqual(M.archivedInvoices(withArchived.map(view), { ...M.NO_FILTERS, search: x.invoiceNo }).map((v) => v.id), [x.id], "…and the filters apply")
  assert.equal(monthTotal(seeded.map((i) => (i.id === x.id ? back : i))), before, "restored: the totals are back exactly")

  /* ---------------------------------------------------------------- 4–5. the store, as each role */
  const stored = (id: string) => prototype.invoices().find((i) => i.id === id)
  const input = without(x, ["id", "createdAt", "updatedAt", "status", "archivedAt", "archiveReason"]) as import("@/features/maintenance/prototype-store").InvoiceInput
  for (const r of ["OWNER", "EMPLOYEE", "EMP1", "TATA_ADBLUE", "ADBLUE"] as const) {
    setRole(r)
    assert.throws(() => prototype.saveInvoice(input), /can't create/, `${r}: no new invoice`)
    assert.throws(() => prototype.saveInvoice({ ...input, remarks: "changed" }, x.id), /can't edit/, `${r}: no edit`)
    assert.throws(() => prototype.archiveInvoice(x.id, "Not allowed"), /can't edit/, `${r}: no archive`)
    assert.throws(() => prototype.deleteInvoice(x.id, "Not allowed"), /can't permanently delete/, `${r}: no permanent deletion`)
    assert.throws(() => prototype.removeAttachment(x.id, x.attachments[0].id, "Not allowed"), /can't permanently delete/, `${r}: no attachment removal`)
  }
  setRole("DEV")
  prototype.archiveInvoice(x.id, "Checking with the workshop")
  assert.equal(stored(x.id)!.status, "ARCHIVED", "Dev archives")
  for (const r of ["OWNER", "EMPLOYEE", "EMP1", "TATA_ADBLUE", "ADBLUE"] as const) {
    setRole(r)
    assert.throws(() => prototype.restoreInvoice(x.id, "Not allowed"), /can't edit/, `${r}: no restore`)
  }
  setRole("DEV")
  assert.throws(() => prototype.saveInvoice({ ...input, remarks: "changed" }, x.id), /archived: restore it/, "an archived invoice can't be edited")
  assert.throws(() => prototype.removeAttachment(x.id, x.attachments[0].id, "Wrong file"), /archived: restore it/, "…nor lose an attachment (even for Dev)")
  assert.throws(() => prototype.archiveInvoice(x.id, "Twice"), /already archived/)
  prototype.restoreInvoice(x.id, "Workshop confirmed")
  assert.deepEqual(data(stored(x.id)!), data(x), "Dev restores: the invoice, items and attachments exactly as before")
  const added = prototype.saveInvoice({ ...input, invoiceNo: "NEW-1" })
  prototype.saveInvoice({ ...input, invoiceNo: "NEW-1", remarks: "Edited by Dev" }, added.id)
  assert.equal(stored(added.id)!.remarks, "Edited by Dev", "Dev adds and edits")
  assert.throws(() => prototype.deleteInvoice(x.id, ""), /Enter the reason for deleting/, "permanent deletion needs a reason")
  assert.throws(() => prototype.deleteInvoice(x.id, "no"), /at least 3 characters/)
  prototype.removeAttachment(x.id, x.attachments[0].id, "Wrong file attached")
  assert.equal(stored(x.id)!.attachments.length, x.attachments.length - 1, "Dev removes an attachment (with a reason)")
  prototype.deleteInvoice(x.id, "Entered by mistake")
  assert.equal(stored(x.id), undefined, "Dev deletes permanently")
  const archivedSample = prototype.invoices().find((i) => i.status === "ARCHIVED")!
  prototype.deleteInvoice(archivedSample.id, "Duplicate — never needed")
  assert.equal(stored(archivedSample.id), undefined, "Dev deletes an archived invoice permanently")
  const log = prototype.events().map((e) => [e.action, e.reason, e.role])
  assert.deepEqual(log, [
    ["ARCHIVED", "Checking with the workshop", "DEV"], ["RESTORED", "Workshop confirmed", "DEV"], ["ATTACHMENT_REMOVED", "Wrong file attached", "DEV"],
    ["DELETED", "Entered by mistake", "DEV"], ["DELETED", "Duplicate — never needed", "DEV"],
  ], "every archive, restore and deletion kept with its reason and role (refused attempts leave nothing)")

  console.log("maintenance (Dev only): archive / restore / permanent deletion — visibility per role, data unchanged, registers and totals, store permissions, reasons: all checks passed")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
