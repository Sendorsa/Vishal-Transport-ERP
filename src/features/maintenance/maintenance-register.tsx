"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { Archive, ArchiveRestore, CalendarDays, FlaskConical, IndianRupee, ListFilter, Paperclip, Percent, Plus, Receipt, RotateCcw, Settings2, Trash2, Wrench, X } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DataTable } from "@/components/shared/data-table"
import { ALL, FilterSelect, SearchBar } from "@/components/shared/filter-bar"
import { EmptyState, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { RowActions } from "@/components/shared/row-actions"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { StatsCard } from "@/components/shared/stats-card"
import { monthLabel } from "@/domain/diesel"
import { archivedInvoices, invoiceActions, monthInvoices, NO_FILTERS, OFFICE_LABEL, sumTotals, type MaintenanceFilters, type MaintenanceView } from "@/domain/maintenance"
import { useCan, useCurrentMonth } from "@/lib/app-state"
import { formatDate, formatINR, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"
import { maintenanceFilterOptions, useMaintenanceActions, useMaintenanceData } from "./maintenance-data"
import { MaintenanceInvoiceDialog } from "./maintenance-invoice-form"
import { MaintenanceListsDialog } from "./maintenance-lists"
import { ArchiveMaintenanceInvoiceDialog, DeleteMaintenanceInvoiceDialog, RestoreMaintenanceInvoiceDialog } from "./maintenance-status-dialogs"

const FILTERS_KEY = "vt:ui:maintenanceFilters" // this tab only: the filters survive opening an invoice and coming back

function loadFilters(): MaintenanceFilters {
  try {
    const raw = sessionStorage.getItem(FILTERS_KEY)
    return raw ? { ...NO_FILTERS, ...(JSON.parse(raw) as Partial<MaintenanceFilters>) } : NO_FILTERS
  } catch {
    return NO_FILTERS
  }
}

/** GUI prototype (owner, 2 Dec 2026): Dev only until the owner approves the screens; the data is demonstration data. */
export const PrototypeBadge = () => (
  <Badge variant="outline" className="gap-1 border-amber-400/70 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
    <FlaskConical className="size-3" /> Prototype · demo data
  </Badge>
)

/**
 * Vehicle Service → Maintenance: the current month's maintenance invoices (one row per workshop bill), modelled on the Tyre
 * register — cards, search, filters, More filters, Add Invoice, Monthly Sheet, Lists. Earlier months: Monthly Sheet.
 * Archived (owner, 2 Dec 2026): every archived invoice, any month, out of every total — Restore (edit) or, for the Owner
 * and Dev, Delete permanently.
 */
export function MaintenanceRegister({ initialView = "active" }: { initialView?: "active" | "archived" }) {
  const can = useCan() // the same audience as Tyre: view / add / edit for Dev, the Owner, the Employee and EMP 1; delete Owner / Dev
  const d = useMaintenanceData()
  const act = useMaintenanceActions()
  const [f, setF] = useState<MaintenanceFilters>(loadFilters)
  const [more, setMore] = useState(false)
  const [lists, setLists] = useState(false)
  const [editor, setEditor] = useState<{ invoice?: MaintenanceView } | null>(null)
  const [deleting, setDeleting] = useState<MaintenanceView | null>(null)
  const [archiving, setArchiving] = useState<MaintenanceView | null>(null)
  const [restoring, setRestoring] = useState<MaintenanceView | null>(null)
  const [view, setView] = useState<"active" | "archived">(initialView)
  const month = useCurrentMonth()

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
  const monthCount = useMemo(() => d.views.filter((v) => v.status !== "ARCHIVED" && v.date.startsWith(month)).length, [d.views, month])
  const archived = useMemo(() => archivedInvoices(d.views, f), [d.views, f])
  const archivedCount = useMemo(() => d.views.filter((v) => v.status === "ARCHIVED").length, [d.views])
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
  const mayEdit = can("maintenance", "edit")
  const actionsOf = (v: MaintenanceView) => invoiceActions(v, (a) => can("maintenance", a))
  if (!d.ready) return <PageSkeleton />
  const inArchive = view === "archived"
  const rows = inArchive ? archived : shown

  return (
    <div className="space-y-5">
      <PageHeader
        title="Maintenance"
        meta={
          <>
            <Badge variant="secondary">Current month · {monthLabel(month)}</Badge>
            <PrototypeBadge />
          </>
        }
        description={
          inArchive
            ? "Archived invoices, any month — out of the register, the Monthly Sheet and every total. Nothing is deleted: restore one to bring it back."
            : "This month's maintenance and repair bills — one row per workshop invoice. Earlier months: Monthly Sheet."
        }
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/maintenance/monthly-sheet" title="Historical monthly records — any month">
                <CalendarDays /> Monthly Sheet
              </Link>
            </Button>
            {(mayCreate || mayEdit) && (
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

      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        <FlaskConical className="size-3.5 shrink-0" />
        GUI prototype for review: invoices, lists and attachments here are demonstration data kept in this browser tab only — nothing is saved to the database or uploaded, and a reload returns to the sample data.
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 px-2 text-xs"
          onClick={() => {
            act.reset()
            toast.success("Sample data restored")
          }}
        >
          <RotateCcw className="size-3" /> Reset sample data
        </Button>
      </p>

      <Tabs value={view} onValueChange={(v) => setView(v as "active" | "archived")}>
        <TabsList>
          <TabsTrigger value="active">Active · {monthLabel(month)}</TabsTrigger>
          <TabsTrigger value="archived">
            <Archive className="size-3.5" /> Archived{archivedCount ? ` (${archivedCount})` : ""}
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {!inArchive && (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatsCard label="Invoices" value={shown.length} hint={chips.length ? `${monthLabel(month)} · matching the filters` : `${monthLabel(month)} (to date)`} icon={Receipt} />
        <StatsCard
          label="Invoice Total"
          value={formatINR(totals.total)}
          hint={office ? `Customers ${formatINR(totals.total - office)} · ${OFFICE_LABEL} ${formatINR(office)}` : `Base ${formatINR(totals.base)} + tax ${formatINR(totals.tax)}`}
          info={`${monthLabel(month)} only. Σ of the shown invoices: base amount (Σ item prices) + SGST + CGST + IGST. ${OFFICE_LABEL} invoices count here, never in a customer's total.`}
          icon={IndianRupee}
          prominent
        />
        <StatsCard label="Tax" value={formatINR(totals.tax)} hint={`SGST ${formatINR(totals.sgst)} · CGST ${formatINR(totals.cgst)} · IGST ${formatINR(totals.igst)}`} icon={Percent} info="Σ the tax of the shown invoices, from each invoice's tax type and rate." />
        <StatsCard label="Maintenance Items" value={itemCount} hint={`item rows on ${monthLabel(month)}'s shown invoices`} icon={Wrench} />
      </div>
      )}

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

      {inArchive && archivedCount === 0 ? (
        <EmptyState icon={Archive} title="No archived invoices" description="Archiving takes an invoice out of the register and every total without deleting it. Archived invoices are listed here, ready to restore." />
      ) : !inArchive && monthCount === 0 ? (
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
          key={view}
          data={rows}
          getRowId={(v) => v.id}
          rowHref={(v) => `/maintenance/${v.id}`}
          initialSort={{ id: "date", desc: true }}
          showFooter={!inArchive}
          emptyMessage={inArchive ? "No archived invoice matches the filters." : `No ${monthLabel(month)} invoice matches the filters.`}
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
            ...(inArchive
              ? [
                  {
                    id: "archived",
                    header: "Archived",
                    sortValue: (v: MaintenanceView) => v.archivedAt ?? "",
                    cell: (v: MaintenanceView) => (
                      <div className="min-w-36 whitespace-normal">
                        <Badge variant="outline" className="gap-1 font-normal">
                          <Archive className="size-3" /> {v.archivedAt ? formatDate(v.archivedAt.slice(0, 10)) : "Archived"}
                        </Badge>
                        {v.archiveReason && <div className="mt-0.5 text-xs text-muted-foreground">{v.archiveReason}</div>}
                      </div>
                    ),
                  },
                ]
              : []),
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
            { id: "total", header: "Total", align: "right", sortValue: (v) => v.totals.total, cell: (v) => <span className="num font-medium">{formatINR(v.totals.total)}</span>, footer: <span className="num">{formatINR(totals.total)}</span> },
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
              cell: (v) => {
                const a = actionsOf(v)
                return (
                  <span className="inline-flex items-center gap-0.5 pointer-coarse:gap-2" onClick={(e) => e.stopPropagation()}>
                    {a.restore && (
                      <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => setRestoring(v)}>
                        <ArchiveRestore className="size-3.5" /> Restore
                      </Button>
                    )}
                    {a.archive && <IconAction label="Archive invoice — out of the register, kept, restorable" onClick={() => setArchiving(v)} icon={<Archive />} />}
                    <RowActions onEdit={a.edit ? () => setEditor({ invoice: v }) : undefined} editLabel="Edit invoice" />
                    {a.delete && <IconAction label="Delete permanently (Owner / Dev)" onClick={() => setDeleting(v)} icon={<Trash2 />} danger />}
                  </span>
                )
              },
            },
          ]}
        />
      )}

      {lists && <MaintenanceListsDialog onClose={() => setLists(false)} />}
      {editor && <MaintenanceInvoiceDialog key={editor.invoice?.id ?? "new"} invoice={editor.invoice} onClose={() => setEditor(null)} />}
      {deleting && <DeleteMaintenanceInvoiceDialog invoice={deleting} onDeleted={() => setDeleting(null)} onClose={() => setDeleting(null)} />}
      {archiving && <ArchiveMaintenanceInvoiceDialog invoice={archiving} onClose={() => setArchiving(null)} />}
      {restoring && <RestoreMaintenanceInvoiceDialog invoice={restoring} onClose={() => setRestoring(null)} />}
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

/** A row's icon action with its tooltip (the RowActions look), for Archive and Delete permanently. */
function IconAction({ label, onClick, icon, danger }: { label: string; onClick: () => void; icon: React.ReactNode; danger?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} className={danger ? "hover:bg-destructive/10 hover:text-destructive" : undefined}>
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
