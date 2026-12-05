"use client"

import { useMemo, useState } from "react"
import { IndianRupee, Percent, Receipt, Sigma, Wrench } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DataTable } from "@/components/shared/data-table"
import { ALL, FilterSelect, SearchBar } from "@/components/shared/filter-bar"
import { NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { SimpleSelect } from "@/components/shared/simple-select"
import { StatsCard } from "@/components/shared/stats-card"
import { monthLabel } from "@/domain/diesel"
import { fyName, fyStartYear } from "@/domain/financial-year"
import { companyGroup, monthInvoices, NO_FILTERS, OFFICE_FILTER, OFFICE_LABEL, spendBy, sumTotals, type MaintenanceFilters, type SpendRow } from "@/domain/maintenance"
import { pickSheetMonth, sheetMonths, sheetYears, type SheetBasis } from "@/domain/tyre"
import { useCan, useCurrentMonth } from "@/lib/app-state"
import { formatDate, formatINR, formatNumber } from "@/lib/format"
import { maintenanceFilterOptions, useMaintenanceData } from "./maintenance-data"
import { OfficeBadge } from "./maintenance-register"

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
const inr = (n: number) => <span className="num">{formatINR(n)}</span>

/**
 * Maintenance → Monthly Sheet (Tyre's Monthly Sheet design): any month of a calendar / financial year, one row per bill,
 * with company- and supplier-wise totals — calculated from the saved bills (a deleted bill is in none of them).
 */
export function MaintenanceMonthlySheet() {
  const can = useCan()
  const d = useMaintenanceData()
  const current = useCurrentMonth()
  const [month, setMonth] = useState(current)
  const [basis, setBasis] = useState<SheetBasis>("calendar")
  const [f, setF] = useState<MaintenanceFilters>(NO_FILTERS)
  const set = (k: keyof MaintenanceFilters) => (v: string) => setF((s) => ({ ...s, [k]: v === ALL ? "" : v }))
  const opts = useMemo(() => maintenanceFilterOptions(d), [d])
  const today = `${current}-01`
  const rows = useMemo(() => monthInvoices(d.views, month, f).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)), [d.views, month, f])
  const t = useMemo(() => sumTotals(rows.map((v) => v.totals)), [rows])
  const items = rows.reduce((n, v) => n + v.items.length, 0)
  const byCompany = useMemo(() => spendBy(rows, companyGroup), [rows])
  const bySupplier = useMemo(() => spendBy(rows, (v) => [v.supplierId, d.master.get(v.supplierId)?.name ?? v.supplierName]), [rows, d])

  if (!can("maintenance")) return <NoAccess what="Maintenance" />
  if (!d.ready) return <PageSkeleton />

  const years = sheetYears(basis, d.views.map((v) => v.date), today)
  const year = basis === "fy" ? fyStartYear(`${month}-01`) : Number(month.slice(0, 4))
  const months = sheetMonths(basis, year, today)
  const period = monthLabel(month) + (month === current ? " (to date)" : "")
  const office = byCompany.find((r) => r.key === OFFICE_FILTER)?.total ?? 0
  const filtered = Object.values(f).some(Boolean)

  return (
    <div className="space-y-5">
      <PageHeader
        title="Maintenance Monthly Sheet"
        backHref="/maintenance"
        backLabel="Maintenance"
        description="Historical monthly records — one row per maintenance invoice of the chosen month, with its totals. Calculated from the invoices, nothing stored."
        actions={
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
            <Tabs
              value={basis}
              onValueChange={(b) => {
                setBasis(b as SheetBasis)
              }}
            >
              <TabsList>
                <TabsTrigger value="calendar">Calendar Year</TabsTrigger>
                <TabsTrigger value="fy">Financial Year</TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-2 sm:w-[22rem]">
              <SimpleSelect value={month} onChange={setMonth} options={months.map((m) => ({ value: m, label: basis === "fy" ? monthLabel(m) : MONTHS[Number(m.slice(5)) - 1] }))} className="text-base font-semibold" />
              <SimpleSelect value={String(year)} onChange={(y) => setMonth(pickSheetMonth(sheetMonths(basis, Number(y), today), month))} options={years.map((y) => ({ value: String(y), label: basis === "fy" ? fyName(y) : String(y) }))} className="text-base font-semibold" />
            </div>
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-5">
        <StatsCard label="Total Invoices" icon={Receipt} value={rows.length} hint={`${period}${filtered ? " · filtered" : ""}`} />
        <StatsCard label="Total Maintenance Items" icon={Wrench} value={items} hint={period} />
        <StatsCard label="Total Base Amount" icon={IndianRupee} value={formatINR(t.base)} hint={period} info="Σ item prices of the invoices shown." />
        <StatsCard label="Total Tax" icon={Percent} value={formatINR(t.tax)} hint={`SGST ${formatINR(t.sgst)} · CGST ${formatINR(t.cgst)} · IGST ${formatINR(t.igst)}`} />
        <StatsCard label="Total Maintenance Expenditure" icon={Sigma} value={formatINR(t.total)} hint={office ? `Customers ${formatINR(t.total - office)} · ${OFFICE_LABEL} ${formatINR(office)}` : `${period} · base + tax${t.discount ? ` − discount ${formatINR(t.discount)}` : ""}`} info="Σ of the invoices shown: base amount + tax − discount (each invoice's discount is taken off after GST)." prominent className="col-span-2 lg:col-span-1" />
      </div>

      <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-center">
        <SearchBar value={f.search} onChange={set("search")} placeholder="Invoice no., vehicle, supplier, item…" className="col-span-2 md:w-72" />
        <FilterSelect value={f.customerId || ALL} onChange={set("customerId")} options={opts.company} placeholder="Company" allLabel="All companies" className="w-full min-w-0 md:w-auto md:min-w-36" />
        <FilterSelect value={f.vehicleId || ALL} onChange={set("vehicleId")} options={opts.vehicle} placeholder="Vehicle" allLabel="All vehicles" className="w-full min-w-0 md:w-auto md:min-w-36" />
        <FilterSelect value={f.supplierId || ALL} onChange={set("supplierId")} options={opts.supplier} placeholder="Supplier" allLabel="All suppliers" className="w-full min-w-0 md:w-auto md:min-w-36" />
        <FilterSelect value={f.itemId || ALL} onChange={set("itemId")} options={opts.item} placeholder="Item" allLabel="All items" className="w-full min-w-0 md:w-auto md:min-w-36" />
        {filtered && (
          <Button variant="ghost" size="sm" className="h-8 text-muted-foreground" onClick={() => setF(NO_FILTERS)}>
            Reset filters
          </Button>
        )}
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold">Invoices · {monthLabel(month)}</h2>
        <DataTable
          data={rows}
          getRowId={(v) => v.id}
          rowHref={(v) => `/maintenance/${v.id}?from=sheet`}
          initialSort={{ id: "date", desc: true }}
          showFooter
          dense
          pageSize={100}
          cardsBelow="xl"
          mobileColumns={["vehicle", "company", "supplier", "total"]}
          emptyMessage={filtered ? `No invoice in ${monthLabel(month)} matches the filters.` : `No maintenance invoices in ${monthLabel(month)}.`}
          columns={[
            { id: "date", header: "Date · Invoice", sortValue: (v) => v.date, cell: (v) => <div><div className="num">{formatDate(v.date)}</div><div className="text-xs text-muted-foreground">{v.invoiceNo}</div></div>, footer: `${rows.length} invoice${rows.length === 1 ? "" : "s"}` },
            { id: "company", header: "Company", sortValue: (v) => v.company, cell: (v) => (v.office ? <OfficeBadge /> : v.company) },
            { id: "vehicle", header: "Vehicle", sortValue: (v) => v.regNo, cell: (v) => <div><div className="num font-medium">{v.regNo}</div><div className="text-xs text-muted-foreground">{v.vehicleType}</div></div> },
            { id: "supplier", header: "Supplier / Workshop", sortValue: (v) => v.supplierName, cell: (v) => <div className="min-w-28 whitespace-normal">{v.supplierName}</div> },
            { id: "km", header: "Service KM", align: "right", sortValue: (v) => v.serviceKm, cell: (v) => <span className="num">{formatNumber(v.serviceKm)}</span> },
            { id: "items", header: "Items", sortValue: (v) => v.items.length, cell: (v) => <div className="max-w-64 text-xs whitespace-normal">{v.items.map((i) => i.itemName).join(" · ")}</div>, footer: `${items} items` },
            { id: "base", header: "Base", align: "right", sortValue: (v) => v.totals.base, cell: (v) => inr(v.totals.base), footer: inr(t.base) },
            { id: "tax", header: "Tax", align: "right", hideOnMobile: true, sortValue: (v) => v.totals.tax, cell: (v) => <div><div>{inr(v.totals.tax)}</div><div className="text-xs text-muted-foreground">{v.taxType === "IGST" ? "IGST" : "SGST + CGST"} {formatNumber(v.taxRate, 2)}%</div></div>, footer: inr(t.tax) },
            { id: "total", header: "Total", align: "right", sortValue: (v) => v.totals.total, cell: (v) => (
                <div>
                  <div className="num font-medium">{formatINR(v.totals.total)}</div>
                  {v.totals.discount > 0 && <div className="num text-xs text-muted-foreground">− {formatINR(v.totals.discount)} discount</div>}
                </div>
              ), footer: inr(t.total) },
          ]}
        />
      </section>

      {rows.length > 0 && (
        <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
          <SpendTable title="Company-wise expenditure" header="Company" rows={byCompany} total={t} />
          <SpendTable title="Supplier-wise expenditure" header="Supplier / Workshop" rows={bySupplier} total={t} />
        </div>
      )}
    </div>
  )
}

function SpendTable({ title, header, rows, total }: { title: string; header: string; rows: SpendRow[]; total: ReturnType<typeof sumTotals> }) {
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground uppercase">{title}</h3>
      <DataTable
        data={rows}
        getRowId={(r) => r.key || "none"}
        initialSort={{ id: "total", desc: true }}
        showFooter
        dense
        columns={[
          { id: "name", header, sortValue: (r) => r.label, cell: (r) => <div>{r.key === OFFICE_FILTER ? <OfficeBadge /> : <span className="font-medium">{r.label}</span>}<div className="text-xs text-muted-foreground">{r.invoices} invoice{r.invoices === 1 ? "" : "s"}</div></div>, footer: "Total" },
          { id: "base", header: "Base", align: "right", sortValue: (r) => r.base, cell: (r) => inr(r.base), footer: inr(total.base) },
          { id: "tax", header: "Tax", align: "right", sortValue: (r) => r.tax, cell: (r) => inr(r.tax), footer: inr(total.tax) },
          // Discount (5 Dec 2026), taken off after GST: shown only when the month has one, so Base + Tax − Discount = Total.
          ...(total.discount ? [{ id: "discount", header: "Discount", align: "right" as const, sortValue: (r: SpendRow) => r.discount, cell: (r: SpendRow) => (r.discount ? `− ${formatINR(r.discount)}` : "—"), footer: `− ${formatINR(total.discount)}` }] : []),
          { id: "total", header: "Total", align: "right", sortValue: (r) => r.total, cell: (r) => <span className="num font-medium">{formatINR(r.total)}</span>, footer: inr(total.total) },
        ]}
      />
    </div>
  )
}
