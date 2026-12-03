/**
 * Tyre Data → Maintenance (GUI prototype, owner 2 Dec 2026). Pure rules and figures of a maintenance invoice: one
 * workshop bill for one vehicle, with item lines (a description and a price each), one tax type and tax rate for the
 * whole invoice, one Service KM reading. Shared by the screens now and by the real API later — nothing here stores data.
 *
 *   Base   = Σ item prices
 *   Tax    = round2(Base × rate / 100) — SGST + CGST: split in half (calculateTax, as Tyre); IGST: all of it
 *   Total  = Base + Tax
 */
import { calculateTax } from "@/domain/pricing"
import { masterKey } from "@/domain/tyre"
import { round2 } from "@/lib/format"

export type MaintenanceTaxType = "CGST_SGST" | "IGST"
export type MaintenanceMasterKind = "SUPPLIER" | "ITEM"

export interface MaintenanceMaster {
  id: string
  kind: MaintenanceMasterKind
  name: string
  status: "ACTIVE" | "ARCHIVED"
}

export interface MaintenanceLine {
  id: string
  itemId: string
  /** The item's name when it was chosen — kept when the list entry is renamed or archived. */
  itemName: string
  price: number
}

export interface MaintenanceAttachment {
  id: string
  fileName: string
  mimeType: "image/jpeg" | "image/png" | "application/pdf"
  sizeBytes: number
  /** Prototype only: a local object URL (or a generated sample). The real module will use private, short-lived links. */
  url: string
  addedAt: string
}

/**
 * ACTIVE: in the register, the Monthly Sheet and every total. ARCHIVED (owner, 2 Dec 2026): out of all of them, but kept
 * whole — its items, amounts and attachments never change — and restorable. Permanent deletion is separate (Owner / Dev).
 */
export type MaintenanceInvoiceStatus = "ACTIVE" | "ARCHIVED"

export interface MaintenanceInvoice {
  id: string
  invoiceNo: string
  date: string
  vehicleId: string
  /** The vehicle's customer on `date`; null exactly when `office`. */
  customerId: string | null
  office: boolean
  supplierId: string
  /** The supplier's name when it was chosen — kept when the list entry is renamed or archived. */
  supplierName: string
  serviceKm: number
  taxType: MaintenanceTaxType
  taxRate: number
  items: MaintenanceLine[]
  remarks: string
  attachments: MaintenanceAttachment[]
  status: MaintenanceInvoiceStatus
  /** When and why it was archived (null while active). The database keeps the reason on the ARCHIVED audit event. */
  archivedAt: string | null
  archiveReason: string | null
  createdAt: string
  updatedAt: string
}

export const OFFICE_LABEL = "Office / No Customer"
export const TAX_TYPE_LABEL: Record<MaintenanceTaxType, string> = { CGST_SGST: "SGST + CGST", IGST: "IGST" }
export const ATTACHMENT_TYPES = ["image/jpeg", "image/png", "application/pdf"] as const
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENTS = 10
export const EDIT_REASON_MIN = 3

export interface MaintenanceTotals {
  base: number
  cgst: number
  sgst: number
  igst: number
  tax: number
  total: number
}

/** The invoice's figures from its item prices, tax type and rate (calculateTax: the same rounding as Tyre). */
export function maintenanceTotals(prices: number[], taxRate: number, taxType: MaintenanceTaxType): MaintenanceTotals {
  const base = round2(prices.reduce((t, p) => t + (Number.isFinite(p) ? p : 0), 0))
  const rate = Number.isFinite(taxRate) && taxRate >= 0 ? taxRate : 0
  const t = calculateTax(base, rate, taxType === "CGST_SGST")
  return { base, cgst: t.cgst, sgst: t.sgst, igst: t.igst, tax: round2(t.cgst + t.sgst + t.igst), total: t.total }
}
export const invoiceTotals = (x: Pick<MaintenanceInvoice, "items" | "taxRate" | "taxType">) => maintenanceTotals(x.items.map((i) => i.price), x.taxRate, x.taxType)

export const sumTotals = (list: MaintenanceTotals[]): MaintenanceTotals =>
  list.reduce((a, t) => ({ base: round2(a.base + t.base), cgst: round2(a.cgst + t.cgst), sgst: round2(a.sgst + t.sgst), igst: round2(a.igst + t.igst), tax: round2(a.tax + t.tax), total: round2(a.total + t.total) }), {
    base: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    tax: 0,
    total: 0,
  })

/** Supplier + invoice number, spaces and case ignored — the duplicate warning's key (never blocks a save). */
export const invoiceKey = (supplierId: string, invoiceNo: string) => `${supplierId}|${masterKey(invoiceNo)}`
export const sameInvoice = (a: Pick<MaintenanceInvoice, "supplierId" | "invoiceNo">, b: Pick<MaintenanceInvoice, "supplierId" | "invoiceNo">) =>
  !!a.supplierId && !!b.invoiceNo.trim() && invoiceKey(a.supplierId, a.invoiceNo) === invoiceKey(b.supplierId, b.invoiceNo)

const twoDecimals = (n: number) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6
/** A price or rate as typed: ₹ / % with at most 2 decimals, 0 allowed. NaN when not a valid number. */
export const money = (s: string) => {
  if (s.trim() === "") return NaN
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 && twoDecimals(n) ? n : NaN
}

/** Why an item line can't be saved, or null. A ₹0 price is allowed (owner, 2 Dec 2026). */
export function lineProblem(l: { itemId: string; price: string }): string | null {
  if (!l.itemId) return "Choose or add the maintenance item"
  if (l.price.trim() === "") return "Enter the price (₹0 is allowed)"
  if (Number.isNaN(money(l.price))) return "Enter the price in rupees — 0 or more, up to 2 decimals"
  return null
}
export function taxRateProblem(s: string): string | null {
  if (s.trim() === "") return "Enter the tax rate"
  const n = money(s)
  if (Number.isNaN(n)) return "Enter the rate as a number with up to 2 decimals"
  if (n > 100) return "The tax rate can't be more than 100%"
  return null
}
export function serviceKmProblem(s: string): string | null {
  if (s.trim() === "") return "Enter the Service KM"
  const n = Number(s)
  if (!Number.isInteger(n) || n < 0) return "Enter whole kilometres (0 or more)"
  return null
}

/** Attachment check before it is added: JPG, PNG or PDF, at most 10 MB, at most 10 per invoice. */
export function attachmentProblem(file: { name: string; type: string; size: number }, count: number): string | null {
  const ext = file.name.toLowerCase().split(".").pop() ?? ""
  const okType = (ATTACHMENT_TYPES as readonly string[]).includes(file.type) && ["jpg", "jpeg", "png", "pdf"].includes(ext)
  if (!okType) return "Only JPG, PNG or PDF files"
  if (file.size <= 0) return "The file is empty"
  if (file.size > MAX_ATTACHMENT_BYTES) return "Larger than 10 MB"
  if (count >= MAX_ATTACHMENTS) return `At most ${MAX_ATTACHMENTS} files per invoice`
  return null
}

export const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)

/**
 * What an edit changes that needs a reason (owner, 2 Dec 2026): date, vehicle, company / Office, supplier, invoice
 * number, Service KM, tax type or rate, or any item line (item, price, lines added or removed). Remarks and
 * attachments alone don't.
 */
export function financialChanges(
  before: MaintenanceInvoice,
  after: Pick<MaintenanceInvoice, "date" | "vehicleId" | "office" | "supplierId" | "invoiceNo" | "serviceKm" | "taxType" | "taxRate"> & { items: { itemId: string; price: number }[] }
): string[] {
  const out: string[] = []
  if (before.date !== after.date) out.push("invoice date")
  if (before.vehicleId !== after.vehicleId) out.push("vehicle")
  if (before.office !== after.office) out.push("Office / No Customer")
  if (before.supplierId !== after.supplierId) out.push("supplier")
  if (masterKey(before.invoiceNo) !== masterKey(after.invoiceNo)) out.push("invoice number")
  if (before.serviceKm !== after.serviceKm) out.push("Service KM")
  if (before.taxType !== after.taxType) out.push("tax type")
  if (before.taxRate !== after.taxRate) out.push("tax rate")
  const lines = (x: { itemId: string; price: number }[]) => JSON.stringify(x.map((i) => [i.itemId, i.price]))
  if (lines(before.items) !== lines(after.items)) out.push("items")
  return out
}

/* ------------------------------------------------------------------ archive, restore, permanent deletion */

/** Why an archive / restore / permanent-deletion reason is refused (null when fine): trimmed, at least 3 characters. */
export function statusReasonProblem(reason: string | null | undefined, what: "archiving" | "restoring" | "deleting"): string | null {
  const r = reason?.trim() ?? ""
  if (!r) return `Enter the reason for ${what} this invoice.`
  if (r.length < EDIT_REASON_MIN) return `The reason must be at least ${EDIT_REASON_MIN} characters.`
  return null
}

/** Archive: only the status (and when / why) changes — never the invoice's data, items or attachments. */
export function archiveInvoice(inv: MaintenanceInvoice, reason: string, at: string): MaintenanceInvoice {
  if (inv.status === "ARCHIVED") throw new Error(`Invoice ${inv.invoiceNo} is already archived.`)
  const problem = statusReasonProblem(reason, "archiving")
  if (problem) throw new Error(problem)
  return { ...inv, status: "ARCHIVED", archivedAt: at, archiveReason: reason.trim(), updatedAt: at }
}

/** Restore: back to the register exactly as it was — again only the status changes. */
export function restoreInvoice(inv: MaintenanceInvoice, reason: string, at: string): MaintenanceInvoice {
  if (inv.status !== "ARCHIVED") throw new Error(`Invoice ${inv.invoiceNo} is not archived.`)
  const problem = statusReasonProblem(reason, "restoring")
  if (problem) throw new Error(problem)
  return { ...inv, status: "ACTIVE", archivedAt: null, archiveReason: null, updatedAt: at }
}

/**
 * Which invoice actions a role is offered (the screens show exactly these; the prototype store and the database refuse the
 * rest). Edit, archive and restore need `edit` (Dev, Owner, Employee, EMP 1); permanent deletion `delete` (Owner / Dev).
 * An archived invoice is never edited and its attachments never removed — restore it first.
 */
export function invoiceActions(inv: Pick<MaintenanceInvoice, "status">, can: (action: "edit" | "delete") => boolean) {
  const archived = inv.status === "ARCHIVED"
  return {
    edit: can("edit") && !archived,
    archive: can("edit") && !archived,
    restore: can("edit") && archived,
    delete: can("delete"),
    removeAttachment: can("delete") && !archived,
  }
}

/* ------------------------------------------------------------------ register and Monthly Sheet */

export interface MaintenanceFilters {
  search: string
  customerId: string
  supplierId: string
  vehicleId: string
  vehicleType: string
  itemId: string
  taxType: string
  invoiceNo: string
}
export const NO_FILTERS: MaintenanceFilters = { search: "", customerId: "", supplierId: "", vehicleId: "", vehicleType: "", itemId: "", taxType: "", invoiceNo: "" }
export const OFFICE_FILTER = "__office__"

/** An invoice as the screens show it: names resolved, totals worked out. */
export interface MaintenanceView extends MaintenanceInvoice {
  regNo: string
  vehicleType: string
  company: string
  /** The supplier list's name today, when it differs from the name on the invoice (renamed since). */
  supplierNow: string | null
  totals: MaintenanceTotals
}

export function matches(v: MaintenanceView, f: MaintenanceFilters): boolean {
  if (f.customerId && (f.customerId === OFFICE_FILTER ? !v.office : v.customerId !== f.customerId)) return false
  if (f.supplierId && v.supplierId !== f.supplierId) return false
  if (f.vehicleId && v.vehicleId !== f.vehicleId) return false
  if (f.vehicleType && v.vehicleType !== f.vehicleType) return false
  if (f.itemId && !v.items.some((i) => i.itemId === f.itemId)) return false
  if (f.taxType && v.taxType !== f.taxType) return false
  if (f.invoiceNo.trim() && !masterKey(v.invoiceNo).includes(masterKey(f.invoiceNo))) return false
  const q = masterKey(f.search)
  if (q) {
    const hay = [v.invoiceNo, v.regNo, v.regNo.replace(/[^A-Za-z0-9]/g, ""), v.supplierName, v.supplierNow ?? "", ...v.items.map((i) => i.itemName)].map(masterKey)
    if (!hay.some((h) => h.includes(q))) return false
  }
  return true
}

/** One month's ACTIVE invoices ("yyyy-MM") that pass the filters — archived ones are in no register, sheet or total. */
export const monthInvoices = (views: MaintenanceView[], month: string, f: MaintenanceFilters) => views.filter((v) => v.status !== "ARCHIVED" && v.date.startsWith(month) && matches(v, f))

/** Every archived invoice (any month) that passes the filters: newest invoice date first, then the latest entered. */
export const archivedInvoices = (views: MaintenanceView[], f: MaintenanceFilters) =>
  views.filter((v) => v.status === "ARCHIVED" && matches(v, f)).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))

export interface SpendRow extends MaintenanceTotals {
  key: string
  label: string
  invoices: number
}
/** Spend per group (company or supplier) — each invoice in exactly one group. */
export function spendBy(views: MaintenanceView[], group: (v: MaintenanceView) => [string, string]): SpendRow[] {
  const by = new Map<string, SpendRow>()
  for (const v of views) {
    const [key, label] = group(v)
    const r = by.get(key) ?? { key, label, invoices: 0, base: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, total: 0 }
    const s = sumTotals([r, v.totals])
    by.set(key, { ...r, ...s, invoices: r.invoices + 1 })
  }
  return [...by.values()].sort((a, b) => b.total - a.total)
}
export const companyGroup = (v: MaintenanceView): [string, string] => (v.office ? [OFFICE_FILTER, OFFICE_LABEL] : [v.customerId ?? "", v.company])
