"use client"

/**
 * Maintenance — GUI PROTOTYPE STORE (owner, 2 Dec 2026). Demonstration data only.
 *
 * Everything here lives in this browser tab's memory: nothing is written to localStorage, the ERP API, Supabase or any
 * cloud storage, and a page reload returns to the sample data. Attachments are local object URLs (URL.createObjectURL)
 * of the files the user picks — never uploaded. Vehicles, customers and their assignments are MOCK data too, so the
 * prototype doesn't depend on (or touch) the ERP's real records.
 *
 * The screens read it only through `useMaintenanceData` / `useMaintenanceActions` (maintenance-data.ts), so the real
 * Maintenance API can replace this file later without rewriting the UI.
 */
import { useSyncExternalStore } from "react"
import { masterKey } from "@/domain/tyre"
import { archiveInvoice, restoreInvoice, statusReasonProblem, type MaintenanceAttachment, type MaintenanceInvoice, type MaintenanceMaster, type MaintenanceMasterKind } from "@/domain/maintenance"
import { todayISO } from "@/lib/format"
import { currentRole } from "@/lib/identity"
import { can } from "@/lib/permissions"
import type { Role } from "@/lib/types"

export interface MockVehicle {
  id: string
  regNo: string
  type: string
  /** Last known odometer — a reference beside Service KM (never updated by Maintenance). */
  odometerKm: number
  odometerDate: string
  status: "ACTIVE" | "ARCHIVED"
}
export interface MockCustomer {
  id: string
  name: string
}
export interface MockAssignment {
  vehicleId: string
  customerId: string | null
  startDate: string
  endDate: string | null
}

interface State {
  vehicles: MockVehicle[]
  customers: MockCustomer[]
  assignments: MockAssignment[]
  masters: MaintenanceMaster[]
  invoices: MaintenanceInvoice[]
  /** Archive / restore / permanent deletion, with their reasons — the prototype's stand-in for the audit trail. */
  events: MaintenanceEvent[]
}
export interface MaintenanceEvent {
  action: "ARCHIVED" | "RESTORED" | "DELETED" | "ATTACHMENT_REMOVED"
  invoiceId: string
  invoiceNo: string
  reason: string
  at: string
  role: Role
}

const uid = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`

/** "yyyy-MM-dd", `n` months before this month, on day `day` (never after today). */
function dated(monthsAgo: number, day: number): string {
  const today = todayISO()
  const [y, m] = today.split("-").map(Number)
  const d = new Date(Date.UTC(y, m - 1 - monthsAgo, 1))
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  const iso = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`
  return iso > today ? today : iso
}

/** A sample "bill photo" (an inline SVG) for the seeded invoices — the user's own files replace these. */
function sampleBillImage(title: string, lines: string[]): string {
  const rows = lines.map((l, i) => `<text x="24" y="${118 + i * 26}" font-size="15" fill="#334155">${l}</text>`).join("")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="560" viewBox="0 0 420 560"><rect width="420" height="560" fill="#fffdf7"/><rect x="12" y="12" width="396" height="536" fill="none" stroke="#cbd5e1" stroke-dasharray="4 4"/><text x="24" y="52" font-size="20" font-weight="700" fill="#0f172a">${title}</text><text x="24" y="78" font-size="12" fill="#64748b">SAMPLE BILL · prototype demonstration image</text><line x1="24" y1="92" x2="396" y2="92" stroke="#e2e8f0"/>${rows}</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** A tiny sample PDF, made on demand (object URL) so it opens in the browser's PDF viewer. */
let samplePdf: string | null = null
export function samplePdfUrl(): string {
  if (samplePdf) return samplePdf
  const text = "(Sample maintenance bill - prototype demonstration PDF) Tj"
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${`BT /F1 12 Tf 30 250 Td ${text} ET`.length} >>\nstream\nBT /F1 12 Tf 30 250 Td ${text} ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  let body = "%PDF-1.4\n"
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(body.length)
    body += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = body.length
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  samplePdf = URL.createObjectURL(new Blob([body], { type: "application/pdf" }))
  return samplePdf
}
export const SAMPLE_PDF = "sample:pdf"

function seed(): State {
  const vehicles: MockVehicle[] = [
    { id: "mv_1", regNo: "TN70AK1869", type: "Bus 55 Seater", odometerKm: 148_320, odometerDate: dated(0, 1), status: "ACTIVE" },
    { id: "mv_2", regNo: "TN70AV2412", type: "Bus 55 Seater", odometerKm: 96_410, odometerDate: dated(1, 27), status: "ACTIVE" },
    { id: "mv_3", regNo: "TN70AX8509", type: "Tempo Traveller 17 Seater", odometerKm: 61_250, odometerDate: dated(1, 30), status: "ACTIVE" },
    { id: "mv_4", regNo: "KA51AF1429", type: "Mini Tanker", odometerKm: 212_870, odometerDate: dated(1, 22), status: "ACTIVE" },
    { id: "mv_5", regNo: "TN70BC4471", type: "Bus 42 Seater", odometerKm: 133_090, odometerDate: dated(1, 18), status: "ACTIVE" },
    { id: "mv_6", regNo: "KA53C0538", type: "Diesel Tanker", odometerKm: 301_440, odometerDate: dated(1, 25), status: "ACTIVE" },
    { id: "mv_7", regNo: "TN70Y9921", type: "Car (Innova)", odometerKm: 74_380, odometerDate: dated(2, 14), status: "ACTIVE" },
  ]
  const customers: MockCustomer[] = [
    { id: "mc_minda", name: "Minda" },
    { id: "mc_jamna", name: "Jamna" },
    { id: "mc_tepl", name: "TEPL" },
    { id: "mc_seating", name: "Seating" },
    { id: "mc_casting", name: "Casting" },
  ]
  const assignments: MockAssignment[] = [
    { vehicleId: "mv_1", customerId: "mc_minda", startDate: "2025-04-01", endDate: null },
    { vehicleId: "mv_2", customerId: "mc_jamna", startDate: "2025-04-01", endDate: null },
    // Transferred: TEPL until the end of two months ago, then Seating — the company follows the invoice date.
    { vehicleId: "mv_3", customerId: "mc_tepl", startDate: "2025-04-01", endDate: dated(2, 31) },
    { vehicleId: "mv_3", customerId: "mc_seating", startDate: dated(1, 1), endDate: null },
    { vehicleId: "mv_5", customerId: "mc_casting", startDate: "2025-04-01", endDate: null },
    { vehicleId: "mv_7", customerId: "mc_minda", startDate: "2025-04-01", endDate: dated(1, 10) },
    // mv_4 and mv_6 (the tankers) have no customer: their invoices are Office / No Customer, chosen explicitly.
  ]
  const S = (id: string, name: string): MaintenanceMaster => ({ id, kind: "SUPPLIER", name, status: "ACTIVE" })
  const I = (id: string, name: string): MaintenanceMaster => ({ id, kind: "ITEM", name, status: "ACTIVE" })
  const masters: MaintenanceMaster[] = [
    S("ms_murugan", "Sri Murugan Auto Works"),
    S("ms_hosur", "Hosur Auto Garage"),
    S("ms_vel", "Vel Diesel Services"),
    S("ms_balaji", "Balaji Electricals"),
    { ...S("ms_oldtown", "Old Town Motors"), status: "ARCHIVED" },
    I("mi_oil", "Engine oil change"),
    I("mi_oilfilter", "Oil filter"),
    I("mi_airfilter", "Air filter cleaning"),
    I("mi_brake", "Brake pad replacement"),
    I("mi_clutch", "Clutch plate replacement"),
    I("mi_battery", "Battery replacement"),
    I("mi_coolant", "Radiator coolant top-up"),
    I("mi_greasing", "Greasing"),
    I("mi_injector", "Fuel injector service"),
    I("mi_wiring", "Headlight wiring repair"),
    I("mi_labour", "Labour charges"),
    I("mi_check", "General check-up"),
  ]
  const name = (id: string) => masters.find((m) => m.id === id)!.name
  const line = (itemId: string, price: number) => ({ id: uid("mnl"), itemId, itemName: name(itemId), price })
  const img = (fileName: string, title: string, rows: string[]): MaintenanceAttachment => ({ id: uid("mna"), fileName, mimeType: "image/jpeg", sizeBytes: 1_850_000 + rows.length * 91_000, url: sampleBillImage(title, rows), addedAt: new Date().toISOString() })
  const pdf = (fileName: string): MaintenanceAttachment => ({ id: uid("mna"), fileName, mimeType: "application/pdf", sizeBytes: 842_000, url: SAMPLE_PDF, addedAt: new Date().toISOString() })
  let n = 0
  const inv = (
    x: Omit<MaintenanceInvoice, "id" | "createdAt" | "updatedAt" | "supplierName" | "remarks" | "attachments" | "status" | "archivedAt" | "archiveReason"> & Partial<Pick<MaintenanceInvoice, "remarks" | "attachments">>
  ): MaintenanceInvoice => {
    const at = new Date(Date.parse(`${x.date}T06:00:00Z`) + ++n * 60_000).toISOString()
    return { remarks: "", attachments: [], ...x, supplierName: name(x.supplierId), status: "ACTIVE", archivedAt: null, archiveReason: null, id: `mnt_demo${String(n).padStart(3, "0")}`, createdAt: at, updatedAt: at }
  }
  const invoices: MaintenanceInvoice[] = [
    // This month
    inv({ invoiceNo: "0452", date: dated(0, 1), vehicleId: "mv_1", customerId: "mc_minda", office: false, supplierId: "ms_murugan", serviceKm: 148_250, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_oil", 4500), line("mi_brake", 3200), line("mi_clutch", 2300)], remarks: "Periodic service at 1,48,000 km.", attachments: [img("bill-0452-front.jpg", "Sri Murugan Auto Works", ["Invoice 0452", "TN70AK1869", "Engine oil change  4,500.00", "Brake pads  3,200.00", "Clutch plate  2,300.00", "Total  11,800.00"]), pdf("invoice-0452.pdf")] }),
    inv({ invoiceNo: "A-17", date: dated(0, 1), vehicleId: "mv_4", customerId: null, office: true, supplierId: "ms_hosur", serviceKm: 212_800, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_coolant", 650), line("mi_greasing", 400), line("mi_labour", 1250)] }),
    inv({ invoiceNo: "VDS/2611", date: dated(0, 2), vehicleId: "mv_2", customerId: "mc_jamna", office: false, supplierId: "ms_vel", serviceKm: 96_400, taxType: "IGST", taxRate: 28, items: [line("mi_injector", 7800), line("mi_labour", 1500)], attachments: [img("vel-diesel-bill.jpg", "Vel Diesel Services", ["Bill VDS/2611", "TN70AV2412", "Injector service  7,800.00", "Labour  1,500.00"])] }),
    inv({ invoiceNo: "BE-1180", date: dated(0, 2), vehicleId: "mv_5", customerId: "mc_casting", office: false, supplierId: "ms_balaji", serviceKm: 133_050, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_battery", 9400), line("mi_wiring", 0)], remarks: "Wiring fixed free of charge with the battery." }),
    // Last month
    inv({ invoiceNo: "0431", date: dated(1, 4), vehicleId: "mv_3", customerId: "mc_seating", office: false, supplierId: "ms_murugan", serviceKm: 60_900, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_oil", 2800), line("mi_oilfilter", 450), line("mi_airfilter", 300)] }),
    inv({ invoiceNo: "A-09", date: dated(1, 8), vehicleId: "mv_6", customerId: null, office: true, supplierId: "ms_hosur", serviceKm: 300_980, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_brake", 5600), line("mi_labour", 1800)], attachments: [pdf("hosur-a09.pdf")] }),
    inv({ invoiceNo: "0438", date: dated(1, 12), vehicleId: "mv_1", customerId: "mc_minda", office: false, supplierId: "ms_murugan", serviceKm: 146_900, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_check", 500), line("mi_greasing", 450)] }),
    inv({ invoiceNo: "VDS/2598", date: dated(1, 19), vehicleId: "mv_5", customerId: "mc_casting", office: false, supplierId: "ms_vel", serviceKm: 132_400, taxType: "IGST", taxRate: 18, items: [line("mi_injector", 6900)] }),
    inv({ invoiceNo: "BE-1162", date: dated(1, 26), vehicleId: "mv_2", customerId: "mc_jamna", office: false, supplierId: "ms_balaji", serviceKm: 95_870, taxType: "CGST_SGST", taxRate: 12.5, items: [line("mi_wiring", 1350), line("mi_labour", 400)] }),
    // An archived sample: the same bill entered twice — out of the register and every total, kept and restorable.
    {
      ...inv({ invoiceNo: "BE 1162", date: dated(1, 26), vehicleId: "mv_2", customerId: "mc_jamna", office: false, supplierId: "ms_balaji", serviceKm: 95_870, taxType: "CGST_SGST", taxRate: 12.5, items: [line("mi_wiring", 1350), line("mi_labour", 400)] }),
      status: "ARCHIVED",
      archivedAt: `${dated(1, 27)}T05:30:00.000Z`,
      archiveReason: "Entered twice — the same bill as BE-1162",
    },
    // Two months ago (mv_3 still with TEPL then)
    inv({ invoiceNo: "OTM-77", date: dated(2, 6), vehicleId: "mv_3", customerId: "mc_tepl", office: false, supplierId: "ms_oldtown", serviceKm: 58_200, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_clutch", 6200), line("mi_labour", 900)], remarks: "Old Town Motors has since been archived — the invoice keeps its name." }),
    inv({ invoiceNo: "0402", date: dated(2, 15), vehicleId: "mv_7", customerId: "mc_minda", office: false, supplierId: "ms_murugan", serviceKm: 73_900, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_oil", 2100), line("mi_oilfilter", 380)] }),
    inv({ invoiceNo: "A-02", date: dated(2, 21), vehicleId: "mv_4", customerId: null, office: true, supplierId: "ms_hosur", serviceKm: 211_640, taxType: "CGST_SGST", taxRate: 18, items: [line("mi_battery", 8800)] }),
    inv({ invoiceNo: "VDS/2577", date: dated(3, 9), vehicleId: "mv_2", customerId: "mc_jamna", office: false, supplierId: "ms_vel", serviceKm: 94_200, taxType: "IGST", taxRate: 28, items: [line("mi_injector", 7200), line("mi_check", 600)] }),
  ]
  return { vehicles, customers, assignments, masters, invoices, events: [] }
}

/* ------------------------------------------------------------------ an in-memory store (this tab only) */

let state: State | null = null
const listeners = new Set<() => void>()
const get = () => (state ??= seed())
const set = (next: State) => {
  state = next
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const empty: State = { vehicles: [], customers: [], assignments: [], masters: [], invoices: [], events: [] }

/** The prototype's data; the server render sees an empty store (the pages show a skeleton until mounted). */
export const usePrototypeState = () => useSyncExternalStore(subscribe, get, () => empty)

export type InvoiceInput = Omit<MaintenanceInvoice, "id" | "createdAt" | "updatedAt" | "status" | "archivedAt" | "archiveReason">

/** As the API's assertCan: the screens hide what a role can't do, and the store refuses it too (the database will as well). */
function allow(action: "create" | "edit" | "delete") {
  if (!can(currentRole(), "maintenance", action)) {
    throw new Error(action === "delete" ? "Your role can't permanently delete maintenance records." : `Your role can't ${action} maintenance invoices.`)
  }
}
function invoiceOf(s: State, id: string) {
  const x = s.invoices.find((i) => i.id === id)
  if (!x) throw new Error("This invoice no longer exists in the prototype data.")
  return x
}
const event = (action: MaintenanceEvent["action"], x: MaintenanceInvoice, reason: string, at: string): MaintenanceEvent => ({ action, invoiceId: x.id, invoiceNo: x.invoiceNo, reason: reason.trim(), at, role: currentRole() })

export const prototype = {
  saveInvoice(input: InvoiceInput, id?: string): MaintenanceInvoice {
    allow(id ? "edit" : "create")
    const s = get()
    const now = new Date().toISOString()
    if (id) {
      const before = invoiceOf(s, id)
      if (before.status === "ARCHIVED") throw new Error(`Invoice ${before.invoiceNo} is archived: restore it before changing it.`)
      const after = { ...before, ...input, updatedAt: now }
      set({ ...s, invoices: s.invoices.map((x) => (x.id === id ? after : x)) })
      return after
    }
    const created: MaintenanceInvoice = { ...input, status: "ACTIVE", archivedAt: null, archiveReason: null, id: uid("mnt"), createdAt: now, updatedAt: now }
    set({ ...s, invoices: [...s.invoices, created] })
    return created
  },
  /** Archive (edit): out of the register and every total; nothing else changes — items, amounts and files are kept. */
  archiveInvoice(id: string, reason: string) {
    allow("edit")
    const s = get()
    const now = new Date().toISOString()
    const after = archiveInvoice(invoiceOf(s, id), reason, now)
    set({ ...s, invoices: s.invoices.map((x) => (x.id === id ? after : x)), events: [...s.events, event("ARCHIVED", after, reason, now)] })
  },
  /** Restore (edit): back to the register exactly as it was. */
  restoreInvoice(id: string, reason: string) {
    allow("edit")
    const s = get()
    const now = new Date().toISOString()
    const after = restoreInvoice(invoiceOf(s, id), reason, now)
    set({ ...s, invoices: s.invoices.map((x) => (x.id === id ? after : x)), events: [...s.events, event("RESTORED", after, reason, now)] })
  },
  /** Permanent deletion (the Owner and Dev only, with a reason): the invoice, its items and its attachments are gone. */
  deleteInvoice(id: string, reason: string) {
    allow("delete")
    const problem = statusReasonProblem(reason, "deleting")
    if (problem) throw new Error(problem)
    const s = get()
    const x = invoiceOf(s, id)
    set({ ...s, invoices: s.invoices.filter((i) => i.id !== id), events: [...s.events, event("DELETED", x, reason, new Date().toISOString())] })
  },
  /** Removing one attachment is a permanent deletion too (the Owner and Dev, with a reason) — never on an archived invoice. */
  removeAttachment(invoiceId: string, attachmentId: string, reason: string) {
    allow("delete")
    const problem = statusReasonProblem(reason, "deleting")
    if (problem) throw new Error(problem)
    const s = get()
    const x = invoiceOf(s, invoiceId)
    if (x.status === "ARCHIVED") throw new Error(`Invoice ${x.invoiceNo} is archived: restore it before removing an attachment.`)
    const now = new Date().toISOString()
    set({
      ...s,
      invoices: s.invoices.map((i) => (i.id === invoiceId ? { ...i, attachments: i.attachments.filter((a) => a.id !== attachmentId), updatedAt: now } : i)),
      events: [...s.events, event("ATTACHMENT_REMOVED", x, reason, now)],
    })
  },
  /** The prototype's event log (archive / restore / deletion reasons), newest last. */
  events: () => get().events,
  /** The prototype's invoices as stored (for the checks). */
  invoices: () => get().invoices,
  /** Adds a list entry — or returns the existing one with the same name (spaces / case ignored; archived ones too). */
  createMaster(kind: MaintenanceMasterKind, name: string): MaintenanceMaster {
    const s = get()
    const clean = name.trim().replace(/\s+/g, " ")
    if (!clean) throw new Error("Enter a name.")
    if (clean.length > 120) throw new Error("At most 120 characters.")
    const existing = s.masters.find((m) => m.kind === kind && masterKey(m.name) === masterKey(clean))
    if (existing) {
      if (existing.status === "ARCHIVED") throw new Error(`"${existing.name}" is archived — restore it from Lists to use it again.`)
      return existing
    }
    const m: MaintenanceMaster = { id: uid(kind === "SUPPLIER" ? "ms" : "mi"), kind, name: clean, status: "ACTIVE" }
    set({ ...s, masters: [...s.masters, m] })
    return m
  },
  renameMaster(id: string, name: string) {
    const s = get()
    const m = s.masters.find((x) => x.id === id)
    if (!m) throw new Error("Not found.")
    const clean = name.trim().replace(/\s+/g, " ")
    if (!clean) throw new Error("Enter a name.")
    if (s.masters.some((x) => x.id !== id && x.kind === m.kind && masterKey(x.name) === masterKey(clean))) throw new Error(`"${clean}" is already in the list.`)
    // Invoices keep the name they were saved with (supplierName / itemName) — only the list changes.
    set({ ...s, masters: s.masters.map((x) => (x.id === id ? { ...x, name: clean } : x)) })
  },
  setMasterStatus(id: string, status: "ACTIVE" | "ARCHIVED") {
    const s = get()
    set({ ...s, masters: s.masters.map((x) => (x.id === id ? { ...x, status } : x)) })
  },
  /** Back to the sample data (the prototype's own Reset). */
  reset() {
    set(seed())
  },
}
