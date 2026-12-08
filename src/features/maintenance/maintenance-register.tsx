"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { CalendarDays, IndianRupee, ListFilter, Paperclip, Percent, Plus, Receipt, Settings2, Wrench, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DataTable } from "@/components/shared/data-table"
import { ALL, FilterSelect, SearchBar } from "@/components/shared/filter-bar"
import { EmptyState, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { RowActions, monthLockedReason } from "@/components/shared/row-actions"
import { StatsCard } from "@/components/shared/stats-card"
import { monthLabel } from "@/domain/diesel"
import { invoiceActions, monthInvoices, NO_FILTERS, OFFICE_LABEL, sumTotals, type MaintenanceFilters, type MaintenanceView } from "@/domain/maintenance"
import { canEditMonth } from "@/domain/month-lock"
import { cleanupMaintenanceFiles } from "@/lib/api/hooks"
import { useCan, useCurrentMonth, useRole } from "@/lib/app-state"
import { canAddMaintenanceListEntries, canManageMaintenanceLists } from "@/lib/permissions"
import { formatDate, formatINR, formatNumber, todayISO } from "@/lib/format"
import { cn } from "@/lib/utils"
import { maintenanceFilterOptions, useMaintenanceData } from "./maintenance-data"
import { DeleteMaintenanceInvoiceDialog } from "./maintenance-delete-dialog"
import { MaintenanceInvoiceDialog } from "./maintenance-invoice-form"
import { MaintenanceListsDialog } from "./maintenance-lists"

const FILTERS_KEY = "vt:ui:maintenanceFilters" // this tab only: the filters survive opening an invoice and coming back

function loadFilters(): MaintenanceFilters {
  try {
    const raw = sessionStorage.getItem(FILTERS_KEY)
    return raw ? { ...NO_FILTERS, ...(JSON.parse(raw) as Partial<MaintenanceFilters>) } : NO_FILTERS
  } catch {
    return NO_FILTERS
  }
}

/**
 * Vehicle Service → Maintenance: the current month's maintenance bills (one row per workshop invoice), modelled on the
 * Tyre register — cards, search, filters, More filters, Add Invoice, Monthly Sheet, Lists. Earlier months: Monthly Sheet.
 * Bills are created, viewed, edited and deleted — never archived (owner, 4 Dec 2026). View / add / edit: Dev, the Owner,
 * the Employee and EMP 1; delete: the Owner and Dev.
 */
export function MaintenanceRegister() {
  const can = useCan()
  const [role] = useRole()
  const d = useMaintenanceData()
  const [f, setF] = useState<MaintenanceFilters>(loadFilters)
  const [more, setMore] = useState(false)
  const [lists, setLists] = useState(false)
  const [editor, setEditor] = useState<{ invoice?: MaintenanceView } | null>(null)
  const [deleting, setDeleting] = useState<MaintenanceView | null>(null)
  const month = useCurrentMonth()
  const today = todayISO()
  const mayDelete = can("maintenance", "delete")
  // The Owner / Dev: files left by deleted bills or unfinished uploads leave Storage (a pass that failed is retried here).
  useEffect(() => {
    if (mayDelete) void cleanupMaintenanceFiles().catch(() => null)
  }, [mayDelete])

  const update = (patch: Partial<MaintenanceFilters>) =>
    setF((s) => {
      const next = { ...s, ...patch }
      try {
        sessionStorage.setItem(FILTERS_KEY, JSON.stringify(next))
      } catch {
        // filters just don't persist
      }
      return next
    })
  const set = (k: keyof MaintenanceFilters) => (v: string) => update({ [k]: v === ALL ? "" : v })

  const shown = useMemo(() => monthInvoices(d.views, month, f).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)), [d.views, f, month])
  const monthCount = useMemo(() => d.views.filter((v) => v.date.startsWith(month)).length, [d.views, month])
  const totals = useMemo(() => sumTotals(shown.map((v) => v.totals)), [shown])
  const office = useMemo(() => sumTotals(shown.filter((v) => v.office).map((v) => v.totals)).total, [shown])
  const itemCount = shown.reduce((t, v) => t + v.items.length, 0)
  const opts = useMemo(() => maintenanceFilterOptions(d), [d])

  const chips: { key: keyof MaintenanceFilters; label: string }[] = []
  const labelOf = (list: { value: string; label: string }[], v: string) => list.find((o) => o.value === v)?.label ?? v
  for (const [k, list, what] of [
    ["customerId", opts.company, "Company"],
    ["supplierId", opts.supplier, "Supplier"],
    ["vehicleId", opts.vehicle, "Vehicle"],
    ["vehicleType", opts.vehicleType, "Type"],
    ["itemId", opts.item, "Item"],
    ["taxType", opts.taxType, "Tax"],
  ] as const)
    if (f[k]) chips.push({ key: k, label: `${what}: ${labelOf(list, f[k])}` })
  if (f.invoiceNo) chips.push({ key: "invoiceNo", label: `Invoice: ${f.invoiceNo}` })
  if (f.search) chips.push({ key: "search", label: `“${f.search}”` })
  const advancedCount = [f.vehicleType, f.itemId, f.taxType, f.invoiceNo].filter(Boolean).length

  if (!can("maintenance")) return <NoAccess what="Maintenance" />
  const mayCreate = can("maintenance", "create")
  const may = invoiceActions((a) => can("maintenance", a))
  const open = (v: MaintenanceView) => canEditMonth(role, v.date.slice(0, 7), today, d.locks)
  if (!d.ready) return <PageSkeleton />
  const rows = shown

  return (
    <div className="space-y-5">
      <PageHeader
        title="Maintenance"
        meta={<Badge variant="secondary">Current month · {monthLabel(month)}</Badge>}
        description="This month's maintenance and repair bills — one row per workshop invoice. Earlier months: Monthly Sheet."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/maintenance/monthly-sheet" title="Historical monthly records — any month">
                <CalendarDays /> Monthly Sheet
              </Link>
            </Button>
            {(canAddMaintenanceListEntries(role) || canManageMaintenanceLists(role)) && (
              <Button variant="outline" onClick={() => setLists(true)}>
                <Settings2 /> Lists
              </Button>
            )}
            {mayCreate && (
              <Button onClick={() => setEditor({})}>
                <Plus /> Add Invoice
              </Button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatsCard label="Invoices" value={shown.length} hint={chips.length ? `${monthLabel(month)} · matching the filters` : `${monthLabel(month)} (to date)`} icon={Receipt} />
        <StatsCard
          label="Invoice Total"
          value={formatINR(totals.total)}
          hint={office ? `Customers ${formatINR(totals.total - office)} · ${OFFICE_LABEL} ${formatINR(office)}` : `Base ${formatINR(totals.base)} + tax ${formatINR(totals.tax)}${totals.discount ? ` − discount ${formatINR(totals.discount)}` : ""}`}
          info={`${monthLabel(month)} only. Σ of the shown invoices: base amount (Σ item prices) + SGST + CGST + IGST − discount (taken off after GST). ${OFFICE_LABEL} invoices count here, never in a customer's total.`}
          icon={IndianRupee}
          prominent
        />
        <StatsCard label="Tax" value={formatINR(totals.tax)} hint={`SGST ${formatINR(totals.sgst)} · CGST ${formatINR(totals.cgst)} · IGST ${formatINR(totals.igst)}`} icon={Percent} info="Σ the tax of the shown invoices, from each invoice's tax type and rate." />
        <StatsCard label="Maintenance Items" value={itemCount} hint={`item rows on ${monthLabel(month)}'s shown invoices`} icon={Wrench} />
      </div>

      <section className="space-y-2">
        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
          <SearchBar value={f.search} onChange={set("search")} placeholder="Invoice no., vehicle, supplier, item…" className="md:w-72" />
          <FilterSelect value={f.customerId || ALL} onChange={set("customerId")} options={opts.company} placeholder="Company" allLabel="All companies" />
          <FilterSelect value={f.supplierId || ALL} onChange={set("supplierId")} options={opts.supplier} placeholder="Supplier" allLabel="All suppliers" />
          <FilterSelect value={f.vehicleId || ALL} onChange={set("vehicleId")} options={opts.vehicle} placeholder="Vehicle" allLabel="All vehicles" />
          <Button variant="outline" size="sm" className="h-8" onClick={() => setMore((m) => !m)} aria-expanded={more}>
            <ListFilter /> More filters{advancedCount ? <Badge variant="secondary">{advancedCount}</Badge> : null}
          </Button>
        </div>
        {more && (
          <div className="grid gap-2 rounded-lg border bg-muted/30 p-3 sm:grid-cols-2 lg:grid-cols-4">
            <FilterSelect value={f.vehicleType || ALL} onChange={set("vehicleType")} options={opts.vehicleType} placeholder="Vehicle type" allLabel="All vehicle types" className="w-full" />
            <FilterSelect value={f.itemId || ALL} onChange={set("itemId")} options={opts.item} placeholder="Maintenance item" allLabel="All maintenance items" className="w-full" />
            <FilterSelect value={f.taxType || ALL} onChange={set("taxType")} options={opts.taxType} placeholder="Tax type" allLabel="All tax types" className="w-full" />
            <Input value={f.invoiceNo} onChange={(e) => update({ invoiceNo: e.target.value })} placeholder="Invoice number" className="h-8 bg-background" aria-label="Invoice number" />
          </div>
        )}
        {chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((c) => (
              <Badge key={c.key} variant="secondary" className="gap-1 pr-1">
                {c.label}
                <button type="button" onClick={() => update({ [c.key]: "" })} className="rounded-sm p-0.5 hover:bg-muted-foreground/20" aria-label={`Remove filter ${c.label}`}>
                  <X className="size-3" />
                </button>
              </Badge>
            ))}
            <Button variant="ghost" size="sm" className="h-6 text-muted-foreground" onClick={() => update(NO_FILTERS)}>
              Reset filters
            </Button>
          </div>
        )}
      </section>

      {monthCount === 0 ? (
        <EmptyState
          icon={Wrench}
          title={`No maintenance invoices in ${monthLabel(month)} yet`}
          description={d.views.length ? "Earlier months' invoices are kept — open them in the Monthly Sheet." : "Record a workshop bill with its maintenance items — oil change, brake pads, battery, labour…"}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {mayCreate && (
                <Button onClick={() => setEditor({})}>
                  <Plus /> Add Invoice
                </Button>
              )}
              {d.views.length > 0 && (
                <Button variant="outline" asChild>
                  <Link href="/maintenance/monthly-sheet">
                    <CalendarDays /> Monthly Sheet
                  </Link>
                </Button>
              )}
            </div>
          }
        />
      ) : (
        <DataTable
          data={rows}
          getRowId={(v) => v.id}
          rowHref={(v) => `/maintenance/${v.id}`}
          initialSort={{ id: "date", desc: true }}
          showFooter
          emptyMessage={`No ${monthLabel(month)} invoice matches the filters.`}
          mobileColumns={["vehicle", "company", "supplier", "total"]}
          cardsBelow="xl"
          columns={[
            {
              id: "date",
              header: "Date · Invoice",
              sortValue: (v) => v.date,
              cell: (v) => (
                <div>
                  <div className="num">{formatDate(v.date)}</div>
                  <div className="text-xs font-medium">{v.invoiceNo}</div>
                </div>
              ),
              footer: `${rows.length} invoice${rows.length === 1 ? "" : "s"}`,
            },
            {
              id: "vehicle",
              header: "Vehicle",
              sortValue: (v) => v.regNo,
              cell: (v) => (
                <div>
                  <div className="num font-medium">{v.regNo}</div>
                  <div className="text-xs text-muted-foreground">{v.vehicleType}</div>
                </div>
              ),
            },
            { id: "company", header: "Company", sortValue: (v) => v.company, cell: (v) => (v.office ? <OfficeBadge /> : v.company) },
            {
              id: "supplier",
              header: "Supplier / Workshop",
              sortValue: (v) => v.supplierName,
              cell: (v) => (
                <div className="min-w-32 whitespace-normal">
                  <div>{v.supplierName}</div>
                  {v.supplierNow && <div className="text-xs text-muted-foreground">now “{v.supplierNow}”</div>}
                </div>
              ),
            },
            { id: "km", header: "Service KM", align: "right", sortValue: (v) => v.serviceKm, cell: (v) => <span className="num">{formatNumber(v.serviceKm)}</span> },
            {
              id: "items",
              header: "Items",
              hideOnMobile: true,
              sortValue: (v) => v.items.length,
              cell: (v) => (
                <div className="max-w-56 whitespace-normal">
                  <span>{v.items[0]?.itemName ?? "—"}</span>
                  {v.items.length > 1 && <span className="text-muted-foreground"> +{v.items.length - 1} more</span>}
                </div>
              ),
              footer: <span className="num">{itemCount} items</span>,
            },
            { id: "base", header: "Base", align: "right", hideOnMobile: true, sortValue: (v) => v.totals.base, cell: (v) => <span className="num">{formatINR(v.totals.base)}</span>, footer: <span className="num">{formatINR(totals.base)}</span> },
            {
              id: "tax",
              header: "Tax",
              align: "right",
              hideOnMobile: true,
              sortValue: (v) => v.totals.tax,
              cell: (v) => (
                <div>
                  <div className="num">{formatINR(v.totals.tax)}</div>
                  <div className="text-xs text-muted-foreground">
                    {v.taxType === "IGST" ? "IGST" : "SGST + CGST"} {formatNumber(v.taxRate, 2)}%
                  </div>
                </div>
              ),
              footer: <span className="num">{formatINR(totals.tax)}</span>,
            },
            { id: "total", header: "Total", align: "right", sortValue: (v) => v.totals.total, cell: (v) => (
                <div>
                  <div className="num font-medium">{formatINR(v.totals.total)}</div>
                  {v.totals.discount > 0 && <div className="num text-xs text-muted-foreground">− {formatINR(v.totals.discount)} discount</div>}
                </div>
              ), footer: <span className="num">{formatINR(totals.total)}</span> },
            {
              id: "files",
              header: "Files",
              align: "right",
              hideOnMobile: true,
              sortValue: (v) => v.attachments.length,
              cell: (v) =>
                v.attachments.length ? (
                  <span className="inline-flex items-center gap-0.5 text-xs" title={`${v.attachments.length} attachment${v.attachments.length === 1 ? "" : "s"}`}>
                    <Paperclip className="size-3.5" />
                    {v.attachments.length}
                  </span>
                ) : (
                  <span className="text-muted-foreground">—</span>
                ),
            },
            {
              id: "act",
              header: "",
              align: "right",
              cell: (v) => (
                <RowActions
                  lockedReason={(may.edit || may.delete) && !open(v) ? monthLockedReason(monthLabel(v.date.slice(0, 7))) : null}
                  onEdit={may.edit ? () => setEditor({ invoice: v }) : undefined}
                  onDelete={may.delete ? () => setDeleting(v) : undefined}
                  editLabel="Edit bill"
                  deleteLabel="Delete bill (Owner / Dev)"
                />
              ),
            },
          ]}
        />
      )}

      {lists && <MaintenanceListsDialog onClose={() => setLists(false)} />}
      {editor && <MaintenanceInvoiceDialog key={editor.invoice?.id ?? "new"} invoice={editor.invoice} onClose={() => setEditor(null)} />}
      {deleting && <DeleteMaintenanceInvoiceDialog invoice={deleting} onDeleted={() => setDeleting(null)} onClose={() => setDeleting(null)} />}
    </div>
  )
}

export function OfficeBadge({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={cn("border-dashed font-normal text-muted-foreground", className)}>
      {OFFICE_LABEL}
    </Badge>
  )
}
