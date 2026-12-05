"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AlertTriangle, FileText, Gauge, Paperclip, Plus, Trash2, Upload, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { CreatableSelect } from "@/components/shared/creatable-select"
import { Field } from "@/components/shared/misc"
import { deletionReasonError } from "@/domain/audit"
import { monthLabel } from "@/domain/diesel"
import {
  attachmentProblem,
  DISCOUNT_TYPE_LABEL,
  discountProblem,
  financialChanges,
  formatBytes,
  lineProblem,
  maintenanceTotals,
  MAX_ATTACHMENTS,
  money,
  OFFICE_LABEL,
  sameInvoice,
  serviceKmProblem,
  taxRateProblem,
  type MaintenanceDiscountType,
  type MaintenanceTaxType,
  type MaintenanceView,
} from "@/domain/maintenance"
import { isSharedBackend } from "@/lib/api/client"
import { useAddMaintenanceFiles, useSaveMaintenanceInvoice, useSaveMaintenanceMaster } from "@/lib/api/hooks"
import { useRole } from "@/lib/app-state"
import { canManageMaintenanceLists } from "@/lib/permissions"
import { formatDate, formatINR, formatNumber, todayISO } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useMaintenanceData } from "./maintenance-data"

interface LineDraft {
  key: string
  /** The saved line's id (an edit) — its stored item name is kept unless the item is changed. */
  id?: string
  itemId: string
  price: string
}
interface PendingFile {
  key: string
  file: File
  url: string
}

let seq = 0
const blankLine = (): LineDraft => ({ key: `l${++seq}`, itemId: "", price: "" })
const ACCEPT = ".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"

/**
 * Add / Edit Maintenance bill — the Tyre invoice modal's shell and behaviour (owner, 2 Dec 2026): large on desktop, full
 * screen on phones, sticky header (who / what) and footer (total, Save), the body scrolls; closing with unsaved input
 * asks first. Saves through the API (create: `create`; edit: `edit` — Dev, Owner, Employee, EMP 1); the files picked
 * are uploaded once the bill is saved (shared database only).
 */
export function MaintenanceInvoiceDialog({ invoice, onClose }: { invoice?: MaintenanceView; onClose: () => void }) {
  const d = useMaintenanceData()
  if (!d.ready) return null
  return <Form invoice={invoice} onClose={onClose} />
}

function Form({ invoice, onClose }: { invoice?: MaintenanceView; onClose: () => void }) {
  const router = useRouter()
  const d = useMaintenanceData()
  const saveInvoice = useSaveMaintenanceInvoice()
  const saveMaster = useSaveMaintenanceMaster()
  const addFiles = useAddMaintenanceFiles()
  const today = todayISO()
  const [role] = useRole()
  // The AdBlue profiles pick existing suppliers / items only (owner, 6 Dec 2026): no "Add new" here (the API refuses it too).
  const lists = canManageMaintenanceLists(role)

  const [f, setF] = useState(() => ({
    invoiceNo: invoice?.invoiceNo ?? "",
    date: invoice?.date ?? today,
    vehicleId: invoice?.vehicleId ?? "",
    supplierId: invoice?.supplierId ?? "",
    serviceKm: invoice ? String(invoice.serviceKm) : "",
    taxType: (invoice?.taxType ?? "CGST_SGST") as MaintenanceTaxType,
    taxRate: invoice ? String(invoice.taxRate) : "", // starts blank: entered by hand (owner, 2 Dec 2026)
    remarks: invoice?.remarks ?? "",
    office: invoice?.office ?? false, // chosen explicitly, never a default
    // Discount (owner, 5 Dec 2026): taken off after GST; blank / 0 = none.
    discountType: (invoice?.discountType ?? "PERCENT") as MaintenanceDiscountType,
    discountValue: invoice?.discountType ? String(invoice.discountValue ?? 0) : "",
  }))
  const [lines, setLines] = useState<LineDraft[]>(() => (invoice ? invoice.items.map((i) => ({ key: `l${++seq}`, id: i.id, itemId: i.itemId, price: String(i.price) })) : [blankLine()]))
  const [files, setFiles] = useState<PendingFile[]>([])
  const [refused, setRefused] = useState<string[]>([])
  const [reason, setReason] = useState("")
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const saved = useRef(false)
  const set = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }))
  const setLine = (key: string, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))

  // Local previews of files picked but not saved are released when the modal closes without saving.
  const filesRef = useRef(files)
  useEffect(() => {
    filesRef.current = files
  }, [files])
  useEffect(() => () => void (!saved.current && filesRef.current.forEach((p) => URL.revokeObjectURL(p.url))), [])

  const keepIds = invoice ? [invoice.supplierId, ...invoice.items.map((i) => i.itemId)] : []
  const supplierOptions = d.options("SUPPLIER", keepIds)
  const itemOptions = d.options("ITEM", keepIds)
  const vehicleOptions = d.vehicles
    .filter((v) => v.status !== "ARCHIVED" || v.id === invoice?.vehicleId)
    .sort((a, b) => a.regNo.localeCompare(b.regNo))
    .map((v) => ({ value: v.id, label: [v.regNo, d.typeOf(v.id)].filter(Boolean).join(" · ") }))

  const vehicle = d.vehicle.get(f.vehicleId)
  const customerId = d.customerOn(f.vehicleId, f.date)
  const noCustomer = !!vehicle && !!f.date && !customerId
  const office = noCustomer && f.office
  const companyProblem = noCustomer && !f.office ? `${vehicle.regNo} has no customer assignment on ${formatDate(f.date)}. Check the invoice date, or record it as ${OFFICE_LABEL}.` : null

  const prices = lines.map((l) => money(l.price))
  const rate = money(f.taxRate)
  const discountNum = money(f.discountValue)
  const discount = f.discountValue.trim() === "" || Number.isNaN(discountNum) || discountNum === 0 ? null : { type: f.discountType, value: discountNum }
  const totals = maintenanceTotals(prices.map((p) => (Number.isNaN(p) ? 0 : p)), Number.isNaN(rate) || rate > 100 ? 0 : rate, f.taxType, discount ?? undefined)
  const half = Number.isNaN(rate) ? null : rate / 2

  const duplicates = useMemo(
    () => (f.supplierId && f.invoiceNo.trim() ? d.views.filter((v) => v.id !== invoice?.id && sameInvoice(v, { supplierId: f.supplierId, invoiceNo: f.invoiceNo })) : []),
    [d.views, f.supplierId, f.invoiceNo, invoice?.id]
  )

  const errors = {
    invoiceNo: !f.invoiceNo.trim() ? "Enter the invoice number" : f.invoiceNo.trim().length > 60 ? "At most 60 characters" : null,
    date: !f.date ? "Enter the invoice date" : f.date > today ? "An invoice can't be dated in the future" : null,
    vehicle: !f.vehicleId ? "Choose the vehicle" : companyProblem,
    supplier: !f.supplierId ? "Choose or add the supplier / workshop" : null,
    serviceKm: serviceKmProblem(f.serviceKm),
    taxRate: taxRateProblem(f.taxRate),
    lines: lines.length === 0 ? "Add at least one maintenance item" : null,
    discount: discountProblem(f.discountType, f.discountValue, totals.base, totals.beforeDiscount),
  }
  const lineError = (l: LineDraft) => lineProblem(l)
  const changed = invoice
    ? financialChanges(invoice, {
        date: f.date,
        vehicleId: f.vehicleId,
        office,
        supplierId: f.supplierId,
        invoiceNo: f.invoiceNo,
        serviceKm: Number(f.serviceKm),
        taxType: f.taxType,
        taxRate: rate,
        discountType: discount?.type ?? null,
        discountValue: discount?.value ?? 0,
        items: lines.map((l, n) => ({ itemId: l.itemId, price: prices[n] })),
      })
    : []
  const reasonError = changed.length ? deletionReasonError(reason, "correcting") : null
  const invalid = Object.values(errors).some(Boolean) || lines.some((l) => lineError(l)) || !!reasonError
  const show = (e: string | null | undefined) => (submitted ? (e ?? undefined) : undefined)

  const pickFiles = (list: FileList | null) => {
    if (!list?.length) return
    const existing = invoice?.attachments.length ?? 0
    const ok: PendingFile[] = []
    const bad: string[] = []
    for (const file of Array.from(list)) {
      const problem = attachmentProblem(file, existing + files.length + ok.length)
      if (problem) bad.push(`${file.name} — ${problem}`)
      else ok.push({ key: `f${++seq}`, file, url: URL.createObjectURL(file) })
    }
    setFiles((fs) => [...fs, ...ok])
    setRefused(bad)
    if (fileInput.current) fileInput.current.value = ""
  }
  const removeFile = (key: string) =>
    setFiles((fs) => {
      const p = fs.find((x) => x.key === key)
      if (p) URL.revokeObjectURL(p.url)
      return fs.filter((x) => x.key !== key)
    })

  const addMaster = async (kind: "SUPPLIER" | "ITEM", name: string, fallback: string) => {
    try {
      const m = await saveMaster.mutateAsync({ kind, name })
      toast.success(`${kind === "SUPPLIER" ? "Supplier" : "Item"} "${m.name}" added to the list`)
      return m.id
    } catch {
      return fallback // the hook shows the error
    }
  }
  const addSupplier = (name: string) => addMaster("SUPPLIER", name, f.supplierId)
  const addItem = (key: string) => (name: string) => addMaster("ITEM", name, lines.find((l) => l.key === key)?.itemId ?? "")

  const submit = async () => {
    setSubmitted(true)
    if (invalid) {
      toast.error(reasonError && !Object.values(errors).some(Boolean) && !lines.some((l) => lineError(l)) ? "Enter the reason for the change" : "Check the highlighted fields")
      return
    }
    setSaving(true)
    try {
      // The API sets the company (the vehicle's customer on the date), the names (kept on an edit unless the supplier /
      // item changes) and the line ids; a financial change carries the reason.
      const savedInvoice = await saveInvoice.mutateAsync({
        id: invoice?.id,
        version: invoice?.updatedAt,
        reason: changed.length ? reason.trim() : undefined,
        data: {
          invoiceNo: f.invoiceNo.trim(),
          date: f.date,
          vehicleId: f.vehicleId,
          office,
          supplierId: f.supplierId,
          serviceKm: Number(f.serviceKm),
          taxType: f.taxType,
          taxRate: rate,
          items: lines.map((l, n) => ({ id: l.id, itemId: l.itemId, price: prices[n] })),
          discountType: discount?.type ?? null,
          discountValue: discount?.value ?? 0,
          remarks: f.remarks.trim(),
        },
      })
      saved.current = true
      const failed = files.length ? await addFiles.mutateAsync({ invoiceId: savedInvoice.id, files: files.map((p) => p.file) }) : []
      files.forEach((p) => URL.revokeObjectURL(p.url))
      const elsewhere = savedInvoice.date.slice(0, 7) !== today.slice(0, 7) ? `Dated ${monthLabel(savedInvoice.date.slice(0, 7))} — it's in the Monthly Sheet.` : undefined
      toast.success(invoice ? "Bill updated" : "Bill saved", {
        description: elsewhere,
        ...(invoice ? {} : { action: { label: "View", onClick: () => router.push(`/maintenance/${savedInvoice.id}`) } }),
      })
      if (failed.length) toast.error(`${failed.length} file${failed.length === 1 ? "" : "s"} not attached — add ${failed.length === 1 ? "it" : "them"} again with Edit`, { description: failed.join("; "), duration: 15000 })
      onClose()
    } catch {
      // the hook shows the error; the form keeps the input
    } finally {
      setSaving(false)
    }
  }

  // Unsaved input: anything typed since the modal opened. Closing then asks first (X, Esc, backdrop, Cancel).
  const snapshot = JSON.stringify([f, lines.map((l) => [l.id, l.itemId, l.price]), files.map((p) => p.key), reason])
  const [initial] = useState(snapshot)
  const dirty = snapshot !== initial
  const [confirmClose, setConfirmClose] = useState(false)
  const requestClose = () => (dirty && !saving ? setConfirmClose(true) : onClose())
  const context = [vehicle?.regNo, customerId ? d.companyName(customerId) : office ? OFFICE_LABEL : null, f.supplierId ? d.master.get(f.supplierId)?.name : null, f.invoiceNo.trim() ? `Invoice ${f.invoiceNo.trim()}` : null].filter(Boolean)
  const attachmentCount = (invoice?.attachments.length ?? 0) + files.length

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && requestClose()}>
        <DialogContent
          className="flex h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1280px,calc(100vw-2rem))] lg:h-[calc(100dvh-3rem)] lg:w-[calc(100vw-3rem)] max-sm:inset-0 max-sm:top-0 max-sm:h-dvh max-sm:w-screen max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <DialogHeader className="shrink-0 gap-1 border-b px-4 py-3 pr-12 sm:px-6">
            <DialogTitle className="text-base font-semibold">{invoice ? "Edit maintenance invoice" : "Add maintenance invoice"}</DialogTitle>
            <DialogDescription className="truncate">{context.length ? context.join(" · ") : "One workshop bill for one vehicle — add a row for each maintenance item on the bill."}</DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
              <div className="min-w-0 space-y-4">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">Invoice details</CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <Field label="Invoice Number" required error={show(errors.invoiceNo)}>
                      <Input value={f.invoiceNo} onChange={(e) => set("invoiceNo")(e.target.value)} placeholder="e.g. 0452" autoComplete="off" aria-invalid={!!show(errors.invoiceNo)} />
                    </Field>
                    <Field label="Invoice Date" required error={show(errors.date)}>
                      <Input type="date" value={f.date} max={today} onChange={(e) => set("date")(e.target.value)} aria-invalid={!!show(errors.date)} />
                    </Field>
                    <Field label="Vehicle Number" required error={show(!f.vehicleId ? errors.vehicle : null)}>
                      <CreatableSelect value={f.vehicleId} options={vehicleOptions} onChange={set("vehicleId")} placeholder="Search registration…" invalid={!!show(!f.vehicleId ? errors.vehicle : null)} />
                    </Field>
                    <Field label="Company Name" hint="From the vehicle's assignment on the invoice date">
                      <div className={cn("flex min-h-9 items-center rounded-md border px-3 text-sm", companyProblem ? "border-destructive/50 bg-destructive/5" : "bg-muted/40")}>
                        {customerId ? d.companyName(customerId) : office ? <span className="font-medium">{OFFICE_LABEL}</span> : <span className="text-muted-foreground">{vehicle ? "No customer on this date" : "Choose a vehicle"}</span>}
                      </div>
                    </Field>
                    <Field label="Vehicle Type" hint="From the vehicle record">
                      <div className="flex min-h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">{vehicle ? d.typeOf(vehicle.id) || "—" : <span className="text-muted-foreground">Choose a vehicle</span>}</div>
                    </Field>
                    <Field label="Service KM" required error={show(errors.serviceKm)} hint="One reading for the whole invoice · whole km">
                      <Input type="number" inputMode="numeric" min={0} step={1} value={f.serviceKm} onChange={(e) => set("serviceKm")(e.target.value)} className="num" aria-invalid={!!show(errors.serviceKm)} />
                    </Field>
                    {vehicle && (
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border bg-muted/40 px-3 py-1.5 text-xs sm:col-span-2 lg:col-span-3" role="note">
                        <Gauge className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="text-muted-foreground">Last known vehicle odometer</span>
                        <span className="num text-sm font-semibold">{formatNumber(vehicle.odometerKm)} km</span>
                        <span className="text-muted-foreground">A reference only — Service KM never updates the odometer</span>
                      </div>
                    )}
                    {noCustomer && (
                      <div className={cn("grid gap-2 rounded-md border px-3 py-2 text-xs sm:col-span-2 lg:col-span-3", companyProblem ? "border-destructive/40 bg-destructive/5" : "bg-muted/40")}>
                        {companyProblem && (
                          <p className="flex items-start gap-2 text-destructive">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {companyProblem}
                          </p>
                        )}
                        <label className="flex items-start gap-2 text-sm">
                          <Checkbox checked={f.office} onCheckedChange={(c) => setF((s) => ({ ...s, office: c === true }))} className="mt-0.5" />
                          <span>
                            Record as <span className="font-medium">{OFFICE_LABEL}</span>
                            <span className="block text-xs text-muted-foreground">Counted in total maintenance spend, never in any customer&apos;s. No customer record is created.</span>
                          </span>
                        </label>
                      </div>
                    )}
                    <Field label="Supplier / Workshop" required error={show(errors.supplier)} className="sm:col-span-2 lg:col-span-3">
                      <CreatableSelect
                        value={f.supplierId}
                        options={supplierOptions}
                        onChange={set("supplierId")}
                        onCreate={lists ? addSupplier : undefined}
                        addLabel="Add New Supplier"
                        createLabel={(q) => `Add new supplier "${q}"`}
                        placeholder={lists ? "Search or add a supplier / workshop…" : "Search a supplier / workshop…"}
                        invalid={!!show(errors.supplier)}
                      />
                    </Field>
                    {invoice && invoice.supplierId === f.supplierId && invoice.supplierNow && (
                      <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-3">
                        On this invoice as <span className="font-medium text-foreground">{invoice.supplierName}</span> — renamed in the list since (now “{invoice.supplierNow}”). The invoice keeps its name.
                      </p>
                    )}
                    {duplicates.length > 0 && (
                      <div className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs sm:col-span-2 lg:col-span-3" role="status">
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
                        <span>
                          Invoice <span className="font-medium">{f.invoiceNo.trim()}</span> from {d.master.get(f.supplierId)?.name} is already recorded:{" "}
                          {duplicates.slice(0, 3).map((v, n) => (
                            <span key={v.id}>
                              {n ? "; " : ""}
                              <Link href={`/maintenance/${v.id}`} className="underline" target="_blank">
                                {formatDate(v.date)} · {v.regNo} · {formatINR(v.totals.total)}
                              </Link>
                            </span>
                          ))}
                          {duplicates.length > 3 ? ` (+${duplicates.length - 3} more)` : ""}. Check it isn&apos;t entered twice — you can still save if it&apos;s a different invoice.
                        </span>
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">Maintenance items · {lines.length}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    <div className="hidden grid-cols-[1.5rem_minmax(0,1fr)_10rem_2rem] gap-2 px-1 text-xs font-medium text-muted-foreground sm:grid">
                      <span>#</span>
                      <span>Item *</span>
                      <span className="text-right">Price (₹) *</span>
                      <span />
                    </div>
                    {lines.map((l, n) => {
                      const err = show(lineError(l))
                      const before = l.id ? invoice?.items.find((i) => i.id === l.id) : undefined
                      const renamed = before && before.itemId === l.itemId && d.master.get(l.itemId)?.name !== before.itemName ? before.itemName : null
                      return (
                        <div key={l.key} className={cn("rounded-lg border p-2 sm:border-0 sm:p-0", err && "border-destructive/50")}>
                          <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_2rem] items-start gap-2 sm:grid-cols-[1.5rem_minmax(0,1fr)_10rem_2rem]">
                            <span className="col-start-1 row-start-1 mt-2 text-xs font-semibold text-muted-foreground">{n + 1}.</span>
                            <div className="col-start-2 row-start-1 min-w-0">
                              <CreatableSelect
                                value={l.itemId}
                                options={itemOptions}
                                onChange={(v) => setLine(l.key, { itemId: v })}
                                onCreate={lists ? addItem(l.key) : undefined}
                                addLabel="Add New Item"
                                createLabel={(q) => `Add new item "${q}"`}
                                placeholder={lists ? "Search or add a maintenance item…" : "Search a maintenance item…"}
                                invalid={!!err && !l.itemId}
                              />
                              {renamed && <p className="mt-1 text-xs text-muted-foreground">On this invoice as “{renamed}” (renamed in the list since)</p>}
                            </div>
                            <Input
                              type="number"
                              inputMode="decimal"
                              min={0}
                              step="0.01"
                              value={l.price}
                              onChange={(e) => setLine(l.key, { price: e.target.value })}
                              placeholder="0.00"
                              aria-label={`Price of item ${n + 1}`}
                              aria-invalid={(!!err && !!lineError({ ...l, itemId: "x" })) || undefined}
                              className="num col-start-2 row-start-2 w-full min-w-0 text-right sm:col-start-3 sm:row-start-1"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="col-start-3 row-start-1 mt-0.5 hover:bg-destructive/10 hover:text-destructive sm:col-start-4"
                              aria-label={`Remove item ${n + 1}`}
                              onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                            >
                              <Trash2 />
                            </Button>
                          </div>
                          {err && <p className="mt-1 ml-8 text-xs text-destructive">{err}</p>}
                        </div>
                      )
                    })}
                    {lines.length === 0 && <p className={cn("rounded-lg border border-dashed p-4 text-center text-sm", show(errors.lines) ? "border-destructive/50 text-destructive" : "text-muted-foreground")}>No maintenance items — add at least one.</p>}
                    <Button type="button" variant="outline" className="w-full border-dashed" onClick={() => setLines((ls) => [...ls, blankLine()])}>
                      <Plus /> Add Item
                    </Button>
                    <div className="flex items-baseline justify-between rounded-md bg-muted/40 px-3 py-2 text-sm">
                      <span className="text-muted-foreground">Base amount · Σ item prices</span>
                      <span className="num font-semibold">{formatINR(totals.base)}</span>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">Tax</CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-4 sm:grid-cols-2">
                    <Field label="Tax Type" required>
                      <div className="grid grid-cols-2 gap-1 rounded-md border p-1" role="radiogroup" aria-label="Tax type">
                        {(["CGST_SGST", "IGST"] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            role="radio"
                            aria-checked={f.taxType === t}
                            onClick={() => set("taxType")(t)}
                            className={cn("rounded px-2 py-1.5 text-sm", f.taxType === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
                          >
                            {t === "CGST_SGST" ? "SGST + CGST" : "IGST"}
                          </button>
                        ))}
                      </div>
                    </Field>
                    <Field label="Tax Rate (%)" required error={show(errors.taxRate)} hint={f.taxType === "CGST_SGST" ? "Split equally: half SGST, half CGST" : "Applied in full as IGST"}>
                      <Input type="number" inputMode="decimal" min={0} max={100} step="0.01" value={f.taxRate} onChange={(e) => set("taxRate")(e.target.value)} placeholder="e.g. 18" className="num" aria-invalid={!!show(errors.taxRate)} />
                    </Field>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-md bg-muted/40 px-3 py-2 text-sm sm:col-span-2">
                      {f.taxType === "IGST" ? (
                        <span>
                          IGST{Number.isNaN(rate) ? "" : ` ${formatNumber(rate, 2)}%`} <span className="num font-medium">{formatINR(totals.igst)}</span>
                        </span>
                      ) : (
                        <>
                          <span>
                            SGST{half === null ? "" : ` ${formatNumber(half, 2)}%`} <span className="num font-medium">{formatINR(totals.sgst)}</span>
                          </span>
                          <span>
                            CGST{half === null ? "" : ` ${formatNumber(half, 2)}%`} <span className="num font-medium">{formatINR(totals.cgst)}</span>
                          </span>
                        </>
                      )}
                      <span className="ml-auto">
                        Tax <span className="num font-semibold">{formatINR(totals.tax)}</span>
                      </span>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">Discount</CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-4 sm:grid-cols-2">
                    <Field label="Discount Type">
                      <div className="grid grid-cols-2 gap-1 rounded-md border p-1" role="radiogroup" aria-label="Discount type">
                        {(["PERCENT", "AMOUNT"] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            role="radio"
                            aria-checked={f.discountType === t}
                            onClick={() => set("discountType")(t)}
                            className={cn("rounded px-2 py-1.5 text-sm", f.discountType === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
                          >
                            {DISCOUNT_TYPE_LABEL[t]}
                          </button>
                        ))}
                      </div>
                    </Field>
                    <Field
                      label={f.discountType === "PERCENT" ? "Discount (%)" : "Discount (₹)"}
                      error={errors.discount ?? undefined}
                      hint={f.discountType === "PERCENT" ? "% of the item total — taken off after GST. Leave blank for none." : "₹ taken off the total after GST. Leave blank for none."}
                    >
                      <Input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={f.discountType === "PERCENT" ? 100 : undefined}
                        step="0.01"
                        value={f.discountValue}
                        onChange={(e) => set("discountValue")(e.target.value)}
                        placeholder="0"
                        className="num"
                        aria-label={f.discountType === "PERCENT" ? "Discount percentage" : "Discount amount"}
                        aria-invalid={!!errors.discount}
                      />
                    </Field>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-md bg-muted/40 px-3 py-2 text-sm sm:col-span-2">
                      <span>
                        Total before discount <span className="num font-medium">{formatINR(totals.beforeDiscount)}</span>
                      </span>
                      <span>
                        Discount <span className="num font-medium">− {formatINR(errors.discount ? 0 : totals.discount)}</span>
                      </span>
                      <span className="ml-auto">
                        Invoice total <span className="num font-semibold">{formatINR(errors.discount ? totals.beforeDiscount : totals.total)}</span>
                      </span>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                    <CardTitle className="text-sm">
                      Bill attachments · {attachmentCount}/{MAX_ATTACHMENTS}
                    </CardTitle>
                    <span className="text-xs text-muted-foreground">JPG, PNG or PDF · up to 10 MB each</span>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {!isSharedBackend && <p className="rounded-md border border-dashed bg-muted/40 px-3 py-2 text-xs text-muted-foreground">Bill files are kept in the shared database&apos;s file storage — they can&apos;t be added in this browser-only workspace.</p>}
                    <input ref={fileInput} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => pickFiles(e.target.files)} />
                    <button
                      type="button"
                      onClick={() => fileInput.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault()
                        if (isSharedBackend) pickFiles(e.dataTransfer.files)
                      }}
                      disabled={!isSharedBackend || attachmentCount >= MAX_ATTACHMENTS}
                      className="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-4 py-5 text-sm text-muted-foreground hover:bg-muted/40 disabled:opacity-50"
                    >
                      <Upload className="size-5" />
                      <span className="font-medium text-foreground">Add photos or PDFs</span>
                      <span className="text-xs">Click to choose several files, or drop them here</span>
                    </button>
                    {refused.length > 0 && (
                      <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
                        <p className="font-medium">Not added:</p>
                        <ul className="list-disc pl-4">
                          {refused.map((r) => (
                            <li key={r}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {(invoice?.attachments.length ?? 0) > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-xs text-muted-foreground">Already attached — opened and removed (Owner / Dev, with a reason) on the bill page:</p>
                        <AttachmentGrid items={invoice!.attachments.map((a) => ({ key: a.id, name: a.fileName, size: a.sizeBytes, image: a.mimeType !== "application/pdf" }))} />
                      </div>
                    )}
                    {files.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-xs text-muted-foreground">Uploaded when you save:</p>
                        <AttachmentGrid items={files.map((p) => ({ key: p.key, name: p.file.name, size: p.file.size, image: p.file.type !== "application/pdf", url: p.url }))} onRemove={removeFile} />
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">Remarks</CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-4">
                    <Field label="Remarks" hint="Optional">
                      <Textarea value={f.remarks} onChange={(e) => set("remarks")(e.target.value)} rows={2} maxLength={2000} />
                    </Field>
                    {invoice && (
                      <Field
                        label="Reason for change"
                        required={changed.length > 0}
                        error={show(reasonError)}
                        hint={changed.length ? `Required — you changed the ${changed.join(", ")}` : "Needed when the date, vehicle, supplier, invoice number, Service KM, tax or items change"}
                      >
                        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this invoice being corrected?" aria-invalid={!!show(reasonError)} />
                      </Field>
                    )}
                  </CardContent>
                </Card>
              </div>

              <aside className="hidden self-start xl:sticky xl:top-0 xl:block">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm">Summary</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-1.5 text-sm">
                    <SummaryRow label={`Items · ${lines.length}`} value={totals.base} />
                    {f.taxType === "IGST" ? (
                      <SummaryRow label={`IGST${Number.isNaN(rate) ? "" : ` ${formatNumber(rate, 2)}%`}`} value={totals.igst} />
                    ) : (
                      <>
                        <SummaryRow label={`SGST${half === null ? "" : ` ${formatNumber(half, 2)}%`}`} value={totals.sgst} />
                        <SummaryRow label={`CGST${half === null ? "" : ` ${formatNumber(half, 2)}%`}`} value={totals.cgst} />
                      </>
                    )}
                    {totals.discount > 0 && !errors.discount && (
                      <>
                        <SummaryRow label="Total before discount" value={totals.beforeDiscount} />
                        <SummaryRow label={`Discount${f.discountType === "PERCENT" ? ` ${formatNumber(discountNum, 2)}%` : ""}`} value={-totals.discount} />
                      </>
                    )}
                    <div className="flex items-baseline justify-between border-t pt-2">
                      <span className="font-semibold">Total</span>
                      <span className="num text-xl font-semibold">{formatINR(totals.total)}</span>
                    </div>
                    <p className="flex items-center gap-1.5 pt-1 text-xs text-muted-foreground">
                      <Paperclip className="size-3.5" /> {attachmentCount} attachment{attachmentCount === 1 ? "" : "s"}
                    </p>
                  </CardContent>
                </Card>
              </aside>
            </div>
          </div>

          <DialogFooter className="mx-0 mb-0 shrink-0 flex-row items-center gap-2 rounded-b-none px-4 py-3 sm:rounded-b-xl sm:px-6 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="mr-auto min-w-0">
              <div className="text-xs text-muted-foreground">
                Total
                <span className="hidden sm:inline">
                  {" "}
                  · base {formatINR(totals.base)} + tax {formatINR(totals.tax)}
                  {totals.discount > 0 && !errors.discount ? ` − discount ${formatINR(totals.discount)}` : ""}
                </span>
              </div>
              <div className="num text-lg leading-tight font-semibold">{formatINR(totals.total)}</div>
            </div>
            <Button variant="outline" onClick={requestClose}>
              Cancel
            </Button>
            <Button onClick={() => void submit()} disabled={saving}>
              {invoice ? "Save changes" : "Save Invoice"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmClose && (
        <Dialog open onOpenChange={(o) => !o && setConfirmClose(false)}>
          <DialogContent className="sm:max-w-sm" showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>Discard unsaved changes?</DialogTitle>
              <DialogDescription>{invoice ? "Your changes to this invoice" : "This invoice, its items and the files you picked"} will be lost.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmClose(false)} autoFocus>
                Keep editing
              </Button>
              <Button variant="destructive" onClick={onClose}>
                Discard
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

function SummaryRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="num">{formatINR(value)}</span>
    </div>
  )
}

/** Thumbnails (a local preview of a picked image) or a file tile, with name and size; ✕ only for files not yet saved. */
function AttachmentGrid({ items, onRemove }: { items: { key: string; name: string; size: number; image: boolean; url?: string }[]; onRemove?: (key: string) => void }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((a) => (
        <li key={a.key} className="group relative overflow-hidden rounded-lg border bg-background">
          <div className="block w-full text-left" title={a.name}>
            <div className="flex aspect-[4/3] items-center justify-center bg-muted/40">
              {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (object URL) of a file not saved yet */}
              {a.image && a.url ? <img src={a.url} alt={a.name} className="size-full object-cover" /> : <FileText className="size-8 text-muted-foreground" />}
            </div>
            <div className="px-2 py-1.5">
              <div className="truncate text-xs font-medium">{a.name}</div>
              <div className="text-[11px] text-muted-foreground">{formatBytes(a.size)}</div>
            </div>
          </div>
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(a.key)}
              className="absolute top-1 right-1 rounded-full bg-background/90 p-1 shadow-sm hover:bg-destructive hover:text-destructive-foreground"
              aria-label={`Remove ${a.name}`}
            >
              <X className="size-3.5" />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

