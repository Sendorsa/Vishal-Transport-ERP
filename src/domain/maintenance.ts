/**
 * Vehicle Service → Maintenance (owner, 2 Dec 2026; released 4 Dec 2026). Pure rules and figures of a maintenance bill:
 * one workshop invoice for one vehicle, with item lines (a description and a price each), one tax type and tax rate for
 * the whole invoice, one Service KM reading. Shared by the screens and the API — nothing here stores data.
 *
 *   Base   = Σ item prices
 *   Tax    = round2(Base × rate / 100) — SGST + CGST: split in half (calculateTax, as Tyre); IGST: all of it
 *   Total  = Base + Tax
 *
 * Bills are created, viewed, edited and deleted — never archived (owner, 4 Dec 2026). Deleting one (Owner / Dev, with a
 * reason) removes its items and attachments; its files are queued for removal from Storage.
 */
import { calculateTax } from "@/domain/pricing"
import { masterKey } from "@/domain/tyre"
import { formatINR, round2 } from "@/lib/format"
import type { MaintenanceAttachment, MaintenanceDiscountType, MaintenanceInvoice, MaintenanceTaxType } from "@/lib/types"

export type { MaintenanceAttachment, MaintenanceDiscountType, MaintenanceInvoice, MaintenanceLine, MaintenanceMaster, MaintenanceMasterKind, MaintenanceTaxType } from "@/lib/types"

/** What the API saves for a bill (the form's values); the company, names and line ids are set by the API. */
export interface MaintenanceInvoiceInput {
  invoiceNo: string
  date: string
  vehicleId: string
  /** "Office / No Customer", chosen explicitly — only for a vehicle with no customer on `date`. */
  office?: boolean
  supplierId: string
  serviceKm: number
  taxType: MaintenanceTaxType
  taxRate: number
  /** `id` = a saved line kept by an edit (its stored item name stays unless the item changes). */
  items: { id?: string; itemId: string; price: number }[]
  /** No discount: null / absent (or a value of 0). The ₹ amount is calculated by the API, never taken from the form. */
  discountType?: MaintenanceDiscountType | null
  discountValue?: number
  remarks?: string
}

export const OFFICE_LABEL = "Office / No Customer"
export const TAX_TYPE_LABEL: Record<MaintenanceTaxType, string> = { CGST_SGST: "SGST + CGST", IGST: "IGST" }
export const ATTACHMENT_TYPES = ["image/jpeg", "image/png", "application/pdf"] as const
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENTS = 10

export interface MaintenanceTotals {
  /** Σ item prices — the taxable amount (a discount never changes it: it comes off after GST). */
  base: number
  cgst: number
  sgst: number
  igst: number
  tax: number
  /** base + tax. */
  beforeDiscount: number
  /** ₹ taken off after GST (0 = none). */
  discount: number
  /** The invoice total: beforeDiscount − discount. */
  total: number
}

export const DISCOUNT_TYPE_LABEL: Record<MaintenanceDiscountType, string> = { PERCENT: "Percentage (%)", AMOUNT: "Fixed amount (₹)" }

/** The ₹ a discount takes off: PERCENT = round2(Σ items × % / 100); AMOUNT = the ₹ entered. 0 without one. */
export function discountAmountOf(type: MaintenanceDiscountType | null | undefined, value: number | null | undefined, base: number) {
  const v = Number.isFinite(value) && value! > 0 ? value! : 0
  if (!type || !v) return 0
  return type === "PERCENT" ? round2((base * v) / 100) : round2(v)
}

/**
 * The invoice's figures from its item prices, tax type and rate (calculateTax: the same rounding as Tyre) and its
 * discount — taken off AFTER GST (owner, 5 Dec 2026): GST is on the full Σ of the items; total = base + GST − discount.
 */
export function maintenanceTotals(prices: number[], taxRate: number, taxType: MaintenanceTaxType, discount?: { type?: MaintenanceDiscountType | null; value?: number | null }): MaintenanceTotals {
  const base = round2(prices.reduce((t, p) => t + (Number.isFinite(p) ? p : 0), 0))
  const rate = Number.isFinite(taxRate) && taxRate >= 0 ? taxRate : 0
  const t = calculateTax(base, rate, taxType === "CGST_SGST")
  const off = discountAmountOf(discount?.type, discount?.value, base)
  return { base, cgst: t.cgst, sgst: t.sgst, igst: t.igst, tax: round2(t.cgst + t.sgst + t.igst), beforeDiscount: t.total, discount: off, total: round2(t.total - off) }
}
export const invoiceTotals = (x: Pick<MaintenanceInvoice, "items" | "taxRate" | "taxType" | "discountType" | "discountValue">) =>
  maintenanceTotals(
    x.items.map((i) => i.price),
    x.taxRate,
    x.taxType,
    { type: x.discountType, value: x.discountValue }
  )

/**
 * Why a discount can't be saved, or null: a number of 0 or more with up to 2 decimals (never negative); a percentage at
 * most 100%; never more than the invoice total before the discount (`beforeDiscount`).
 */
export function discountProblem(type: MaintenanceDiscountType | null | undefined, value: string, base: number, beforeDiscount: number): string | null {
  if (!type || value.trim() === "") return null // no discount
  const n = money(value)
  if (Number.isNaN(n)) return "Enter the discount as a number — 0 or more, up to 2 decimals"
  if (type === "PERCENT" && n > 100) return "A percentage discount can't be more than 100%"
  const off = discountAmountOf(type, n, base)
  if (off > beforeDiscount) return `The discount (${formatINR(off)}) can't be more than the invoice total before discount (${formatINR(beforeDiscount)})`
  return null
}

export const sumTotals = (list: MaintenanceTotals[]): MaintenanceTotals =>
  list.reduce(
    (a, t) => ({
      base: round2(a.base + t.base),
      cgst: round2(a.cgst + t.cgst),
      sgst: round2(a.sgst + t.sgst),
      igst: round2(a.igst + t.igst),
      tax: round2(a.tax + t.tax),
      beforeDiscount: round2(a.beforeDiscount + t.beforeDiscount),
      discount: round2(a.discount + t.discount),
      total: round2(a.total + t.total),
    }),
    { base: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, beforeDiscount: 0, discount: 0, total: 0 }
  )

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
 * number, Service KM, tax type or rate, the discount (5 Dec 2026), or any item line (item, price, lines added or removed). Remarks and
 * attachments alone don't.
 */
export function financialChanges(
  before: MaintenanceInvoice,
  after: Pick<MaintenanceInvoice, "date" | "vehicleId" | "office" | "supplierId" | "invoiceNo" | "serviceKm" | "taxType" | "taxRate" | "discountType" | "discountValue"> & { items: { itemId: string; price: number }[] }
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
  if ((before.discountType ?? null) !== (after.discountType ?? null) || (before.discountValue ?? 0) !== (after.discountValue ?? 0)) out.push("discount")
  const lines = (x: { itemId: string; price: number }[]) => JSON.stringify(x.map((i) => [i.itemId, i.price]))
  if (lines(before.items) !== lines(after.items)) out.push("items")
  return out
}

/* ------------------------------------------------------------------ what a role may do with a bill */

/**
 * The bill actions a role is offered (the screens show exactly these; the API, RLS and Storage rules refuse the rest):
 * edit and add files — `edit` (Dev, Owner, Employee, EMP 1); delete a bill or remove a file — `delete` (Owner / Dev).
 */
export const invoiceActions = (can: (action: "edit" | "delete") => boolean) => ({ edit: can("edit"), delete: can("delete"), removeAttachment: can("delete") })

/** A file's extension from its type (the Storage path's), JPG / PNG / PDF only. */
export const attachmentExt = (mimeType: MaintenanceAttachment["mimeType"]) => (mimeType === "application/pdf" ? "pdf" : mimeType === "image/png" ? "png" : "jpg")
export const attachmentPath = (invoiceId: string, attachmentId: string, mimeType: MaintenanceAttachment["mimeType"]) => `invoices/${invoiceId}/${attachmentId}.${attachmentExt(mimeType)}`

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

/** One month's invoices ("yyyy-MM") that pass the filters — the register, the Monthly Sheet and every total. */
export const monthInvoices = (views: MaintenanceView[], month: string, f: MaintenanceFilters) => views.filter((v) => v.date.startsWith(month) && matches(v, f))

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
    const r = by.get(key) ?? { key, label, invoices: 0, base: 0, cgst: 0, sgst: 0, igst: 0, tax: 0, beforeDiscount: 0, discount: 0, total: 0 }
    const s = sumTotals([r, v.totals])
    by.set(key, { ...r, ...s, invoices: r.invoices + 1 })
  }
  return [...by.values()].sort((a, b) => b.total - a.total)
}
export const companyGroup = (v: MaintenanceView): [string, string] => (v.office ? [OFFICE_FILTER, OFFICE_LABEL] : [v.customerId ?? "", v.company])
