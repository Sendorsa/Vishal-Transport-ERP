"use client"

import { AdBlueDashboardCards } from "@/features/adblue/adblue-inventory"
import { useMemo, useState } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  Bus,
  Fuel,
  HandCoins,
  Receipt,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartCard } from "@/components/shared/chart-card"
import { Money, PageSkeleton, PeriodSelect } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { StatsCard } from "@/components/shared/stats-card"
import { PERIOD_OPTIONS, type PeriodPreset } from "@/domain/periods"
import { useDashboardFigures, useVehicles } from "@/lib/api/hooks"
import { FuelTypeRows } from "@/features/diesel/fuel-type-summary"
import { DocumentAlertsCard } from "@/features/vehicles/document-alerts"
import { useCan, useCompanyScope } from "@/lib/app-state"
import { formatINR, formatDateLong, formatNumber, formatPercent, todayISO } from "@/lib/format"
import {
  CustomerProfitChart,
  DieselTrendChart,
  ExpenseTrendChart,
  RevenueTrendChart,
  VehicleProfitChart,
} from "@/features/analytics/charts"

export function DashboardView() {
  const [period, setPeriod] = useState<PeriodPreset>("last_month")
  const [scope] = useCompanyScope()
  const can = useCan()
  const finance = can("finance", "view")
  // Worked out on the server (domain/report-figures.ts): only the figures come to the browser.
  const { data: m, isLoading } = useDashboardFigures(period, scope)
  // The document alerts card: the company's vehicles (as scopeDataset scopes them).
  const allVehicles = useVehicles().data
  const vehicles = useMemo(() => (allVehicles ?? []).filter((v) => scope === "GROUP" || v.companyCode === scope), [allVehicles, scope])
  const today = todayISO()

  if (isLoading || !m) return <PageSkeleton />

  const periodLabel = `${formatDateLong(m.range.from)} – ${formatDateLong(m.range.to)}`
  const km = m.tripsInRange.reduce((s, t) => s + t.distanceKm, 0)

  return (
    <div className="space-y-4">
      <PageHeader
        title="Dashboard"
        description={`${scope === "GROUP" ? "Vishal Group (VT + VTHPL)" : scope === "VT" ? "Vishal Transport" : "VTHPL"} · ${periodLabel}`}
        actions={<PeriodSelect value={period} onChange={setPeriod} />}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {finance && (
          <>
            <StatsCard label="Receivables" value={formatINR(m.receivables)} icon={HandCoins} hint={`${formatINR(m.overdueAmount)} overdue`} href="/invoices" />
            <StatsCard label="Payables" value={formatINR(m.payables)} icon={Wallet} hint="Diesel vendors (credit)" href="/diesel/ledger" />
            <StatsCard label="Revenue" value={formatINR(m.revenue)} icon={TrendingUp} delta={m.deltas.revenue} hint="vs prev. period" />
            <StatsCard label="Expenses" value={formatINR(m.expenses)} icon={TrendingDown} delta={m.deltas.expenses} invertDelta hint="vs prev. period" />
            <StatsCard
              label="Profit"
              value={formatINR(m.profit)}
              icon={Receipt}
              tone={m.profit < 0 ? "negative" : "positive"}
              hint={`Margin ${formatPercent(m.revenue ? (m.profit / m.revenue) * 100 : 0)}`}
              href="/reports?tab=pnl"
            />
          </>
        )}
        <StatsCard label="Fuel cost" value={formatINR(m.diesel)} icon={Fuel} delta={m.deltas.diesel} invertDelta hint={m.fuels.length > 1 ? "All vehicles · by fuel type below" : `${formatNumber(m.litres)} L`} href="/diesel" info="Σ amount of every vehicle fill in the period (Diesel, Petrol and EV charging) — split by fuel type in Fuel by type." />
        <StatsCard label="Active vehicles" value={`${m.activeVehicles} / ${m.totalVehicles}`} icon={Bus} hint={`${m.workshop} in workshop`} href="/vehicles" />
        <StatsCard label="Active customers" value={m.activeCustomers} icon={Users} hint={`${m.recentCustomers} with trips in 30 days`} href="/customers" />
        {!finance && <StatsCard label="Trips / km" value={formatNumber(m.tripsInRange.length)} icon={Bus} hint={`${formatNumber(km)} km run`} href="/trips" />}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <AdBlueDashboardCards />
      </div>

      {m.fuels.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Fuel by type · {periodLabel}</h2>
          <FuelTypeRows fuels={m.fuels} period={PERIOD_OPTIONS.find((p) => p.value === period)?.label ?? ""} vehicles={m.fleet} />
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {finance ? (
          <>
            <ChartCard title="Revenue trend" description="Earned on completed trips, ex-GST · last 6 months">
              <RevenueTrendChart data={m.series} />
            </ChartCard>
            <ChartCard title="Expense trend" description="Diesel vs all other expense heads">
              <ExpenseTrendChart data={m.series} />
            </ChartCard>
            <ChartCard
              title="Customer profitability"
              description="Revenue vs contribution after vehicle-level costs"
              action={
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/reports?tab=customers">Report</Link>
                </Button>
              }
            >
              <CustomerProfitChart rows={m.customerProfit} />
            </ChartCard>
            <ChartCard
              title="Vehicle profitability"
              description="Top and bottom vehicles by contribution"
              action={
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/reports?tab=vehicles">Report</Link>
                </Button>
              }
            >
              <VehicleProfitChart rows={m.vehicleProfit} />
            </ChartCard>
          </>
        ) : (
          <ChartCard title="Diesel trend" description="Monthly cost and litres" className="lg:col-span-2">
            <DieselTrendChart data={m.series} />
          </ChartCard>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {finance && (
          <Card size="sm" className="gap-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <AlertTriangle className="size-4 text-destructive" /> Overdue invoices
              </CardTitle>
              <CardAction>
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/invoices?status=OVERDUE">View all</Link>
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent className="px-0">
              {m.overdue.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">Nothing overdue 🎉</p>
              ) : (
                <ul className="divide-y">
                  {m.overdue.slice(0, 6).map((inv) => (
                    <li key={inv.id}>
                      <Link href={`/invoices/${inv.id}`} className="flex items-center justify-between gap-2 px-4 py-2 text-sm hover:bg-muted/50">
                        <div className="min-w-0">
                          <div className="truncate font-medium">{m.customerNames[inv.customerId]}</div>
                          <div className="text-xs text-muted-foreground">
                            {inv.invoiceNo} · {inv.daysOverdue} days overdue
                          </div>
                        </div>
                        <Money value={inv.outstanding} className="font-medium" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        )}

        <DocumentAlertsCard vehicles={vehicles} today={today} limit={6} />

        <Card size="sm" className="gap-2">
          <CardHeader>
            <CardTitle className="text-sm font-semibold">Ready to bill</CardTitle>
            <CardAction>
              {can("invoices", "create") && (
                <Button size="sm" variant="outline" asChild>
                  <Link href="/invoices/new">Create invoice</Link>
                </Button>
              )}
            </CardAction>
          </CardHeader>
          <CardContent className="space-y-3">
            <div>
              <div className="num text-2xl font-semibold">{finance ? formatINR(m.unbilledValue) : formatNumber(m.unbilledCount)}</div>
              <p className="text-xs text-muted-foreground">
                {formatNumber(m.unbilledCount)} completed trips not yet invoiced
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 border-t pt-3 text-sm">
              <div>
                <div className="text-xs text-muted-foreground">Trips in period</div>
                <div className="num font-medium">{formatNumber(m.tripsInRange.length)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Km run</div>
                <div className="num font-medium">{formatNumber(km)}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Diesel / km</div>
                <div className="num font-medium">{km ? formatINR((m.diesel / km)) : "—"}</div>
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Fleet kmpl</div>
                <div className="num font-medium">{m.litres && km ? (km / m.litres).toFixed(2) : "—"}</div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
