"use client"

import { useMemo, useState } from "react"
import { ChevronLeft, ChevronRight, IndianRupee, Layers, ListChecks, Truck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DataTable } from "@/components/shared/data-table"
import { Money } from "@/components/shared/misc"
import { Skeleton } from "@/components/ui/skeleton"
import { StatsCard } from "@/components/shared/stats-card"
import {
  CUSTOMER_EXPENSE_CATEGORIES,
  categoryTotals,
  customerExpenseCategoriesFor,
  customerMonthItems,
  selectedTotal,
  vehicleBreakdown,
  vehiclesIncluded,
  type CustomerExpenseCategory,
  type CustomerExpenseItem,
} from "@/domain/customer-expenses"
import { monthLabel, prevMonthKey } from "@/domain/diesel"
import { customerOnDate } from "@/domain/expenses"
import { useAdBlueMonth, useDieselScope, useExpenses, useTyreInvoices, useVehicleAssignments, useVehicles } from "@/lib/api/hooks"
import { useCurrentMonth, useRole } from "@/lib/app-state"
import { formatDate, formatINR } from "@/lib/format"
import { cn } from "@/lib/utils"
import { MonthSelect } from "@/features/diesel/parts"

const nextMonthKey = (m: string) => {
  const [y, mo] = m.split("-").map(Number)
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`
}
/** The months offered: the last three years up to the current month (never a future one). */
const monthOptions = (current: string) => Array.from({ length: 36 }).reduce<string[]>((acc) => [...acc, acc.length ? prevMonthKey(acc.at(-1)!) : current], [])

/**
 * Customer → Monthly Expenses tab (owner, 1 Dec 2026): the month's costs of the vehicles assigned to this customer on each
 * record's date (domain/customer-expenses.ts). Only the categories the role may view are offered and loaded; a source
 * that couldn't be loaded says so and is never counted as ₹0. Choosing categories changes the total, nothing else.
 */
export function CustomerMonthlyExpenses({ customerId }: { customerId: string }) {
  const [role] = useRole()
  const current = useCurrentMonth()
  const [picked, setPicked] = useState<string | null>(null)
  const month = picked && picked <= current ? picked : current
  const [deselected, setDeselected] = useState<ReadonlySet<CustomerExpenseCategory>>(new Set())
  const [openCategory, setOpenCategory] = useState<CustomerExpenseCategory | null>(null)

  // Who may see what — exactly the modules' own permissions (Expense sections: EMP 1 never Insurance; the Employee none).
  const allowed = useMemo(() => customerExpenseCategoriesFor(role), [role])
  const has = (k: CustomerExpenseCategory) => allowed.some((c) => c.key === k)

  // The month's records only: Diesel and AdBlue by month (never their whole history); the small Expense and Tyre lists.
  const diesel = useDieselScope(has("DIESEL") ? { months: [month] } : "none")
  const adblue = useAdBlueMonth(month, has("ADBLUE"))
  const expenses = useExpenses()
  const tyres = useTyreInvoices(has("TYRE"))
  const assignments = useVehicleAssignments()
  const vehicles = useVehicles()
  const regOf = useMemo(() => {
    const m = new Map((vehicles.data ?? []).map((v) => [v.id, v.regNo]))
    return (id: string) => m.get(id) ?? "Unknown vehicle"
  }, [vehicles.data])

  // Each category's source: still loading, or failed (then shown as not loaded and never counted).
  const state = (k: CustomerExpenseCategory) =>
    k === "DIESEL" ? { loading: diesel.isLoading, error: diesel.error } : k === "ADBLUE" ? { loading: adblue.isLoading, error: adblue.error } : k === "TYRE" ? { loading: tyres.isLoading, error: tyres.error } : { loading: expenses.isLoading, error: expenses.error }
  const failed = allowed.filter((c) => !!state(c.key).error).map((c) => c.key)
  const available = allowed.filter((c) => !failed.includes(c.key))
  const ok = (k: CustomerExpenseCategory) => available.some((c) => c.key === k)
  const selected = new Set(available.map((c) => c.key).filter((k) => !deselected.has(k)))

  if (!allowed.length) return null
  if (assignments.isLoading || vehicles.isLoading || allowed.some((c) => state(c.key).loading) || !assignments.data) return <Skeleton className="h-48 w-full" />

  // One month of one customer's records: small, worked out on each render.
  const sheet = customerMonthItems({
    customerId,
    month,
    customerOn: customerOnDate(assignments.data),
    diesel: ok("DIESEL") ? diesel.diesel : undefined,
    adblue: ok("ADBLUE") ? adblue.data : undefined,
    expenses: (expenses.data ?? []).filter((x) => ok(x.section)),
    tyres: ok("TYRE") ? tyres.data : undefined,
  })
  const totals = categoryTotals(sheet.items)
  const total = selectedTotal(sheet.items, selected)
  const byVehicle = vehicleBreakdown(sheet.items, selected)
  const vehicleCount = vehiclesIncluded(sheet.items, selected)
  const toggle = (k: CustomerExpenseCategory) =>
    setDeselected((s) => {
      const next = new Set(s)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  const labelOf = (k: CustomerExpenseCategory) => CUSTOMER_EXPENSE_CATEGORIES.find((c) => c.key === k)!.label
  const open = openCategory ? sheet.items.filter((i) => i.category === openCategory) : []
  const months = monthOptions(current)

  return (
    <div className="space-y-4">
      {/* Month: ◀ month ▶, the current month by default, never a future one. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon-sm" onClick={() => setPicked(prevMonthKey(month))} disabled={month <= months.at(-1)!} aria-label="Previous month">
          <ChevronLeft />
        </Button>
        <MonthSelect months={months} value={month} onChange={setPicked} />
        <Button variant="outline" size="icon-sm" onClick={() => setPicked(nextMonthKey(month))} disabled={month >= current} aria-label="Next month">
          <ChevronRight />
        </Button>
        <span className="text-xs text-muted-foreground">Expenses of the vehicles assigned to this customer on each record&apos;s date.</span>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <StatsCard prominent label="Total Expense" value={formatINR(total)} icon={IndianRupee} hint={`${monthLabel(month)} · ${selected.size} of ${available.length} categories`} info="Σ the amounts of the selected categories' records in the month, each record once." />
        <StatsCard label="Vehicles Included" value={vehicleCount} icon={Truck} hint="With a cost in the selected categories" />
        <StatsCard label="Records" value={sheet.items.filter((i) => selected.has(i.category)).length} icon={Layers} hint="In the selected categories" />
      </div>

      {/* Categories: choose which ones the total adds; every category's figure stays visible. */}
      <Card size="sm" className="gap-2 px-0">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4">
          <h3 className="inline-flex items-center gap-2 text-sm font-semibold">
            <ListChecks className="size-4" /> Expense categories
          </h3>
          <div className="flex gap-1">
            <Button variant="ghost" size="sm" className="h-7" onClick={() => setDeselected(new Set())}>
              Select All
            </Button>
            <Button variant="ghost" size="sm" className="h-7" onClick={() => setDeselected(new Set(allowed.map((c) => c.key)))}>
              Clear All
            </Button>
          </div>
        </div>
        <ul className="divide-y border-t">
          {allowed.map((c) => {
            const t = totals.get(c.key)
            const off = failed.includes(c.key)
            const on = selected.has(c.key)
            return (
              <li key={c.key} className={cn("flex items-center gap-3 px-4 py-2 text-sm", !on && "text-muted-foreground")}>
                <Checkbox id={`cat-${c.key}`} checked={on} disabled={off} onCheckedChange={() => toggle(c.key)} aria-label={`Include ${c.label}`} />
                <label htmlFor={`cat-${c.key}`} className="min-w-0 flex-1 cursor-pointer">
                  <span className="font-medium">{c.label}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{off ? "Couldn't be loaded — not counted" : `${t?.count ?? 0} record${t?.count === 1 ? "" : "s"}${on ? "" : " · not in the total"}`}</span>
                </label>
                {!off && <Money value={t?.total ?? 0} className={cn("text-sm", !on && "line-through opacity-60")} />}
                {!off && (t?.count ?? 0) > 0 && (
                  <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setOpenCategory(c.key)}>
                    View
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
        {(sheet.leftOut.shared > 0 || sheet.leftOut.noVehicle > 0) && (
          <p className="px-4 text-xs text-muted-foreground">
            Not in any customer&apos;s sheet: {sheet.leftOut.shared > 0 && `${sheet.leftOut.shared} broker bill${sheet.leftOut.shared === 1 ? "" : "s"} naming vehicles of more than one customer`}
            {sheet.leftOut.shared > 0 && sheet.leftOut.noVehicle > 0 && " · "}
            {sheet.leftOut.noVehicle > 0 && `${sheet.leftOut.noVehicle} broker bill${sheet.leftOut.noVehicle === 1 ? "" : "s"} naming no vehicle`}.
          </p>
        )}
      </Card>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">By vehicle · {monthLabel(month)}</h3>
        <DataTable
          data={byVehicle}
          getRowId={(r) => r.key}
          dense
          pageSize={50}
          emptyMessage={selected.size ? "No expenses in the selected categories this month." : "No category selected."}
          columns={[
            { id: "veh", header: "Vehicle", sortValue: (r) => r.vehicleIds.map(regOf).join(", "), cell: (r) => <span className="font-medium">{r.vehicleIds.length > 1 ? `${r.vehicleIds.map(regOf).join(", ")} (one bill)` : regOf(r.vehicleIds[0])}</span> },
            {
              id: "parts",
              header: "Categories",
              cell: (r) => (
                <span className="text-xs whitespace-normal text-muted-foreground">
                  {CUSTOMER_EXPENSE_CATEGORIES.filter((c) => r.byCategory[c.key] !== undefined).map((c) => `${c.label} ${formatINR(r.byCategory[c.key]!)}`).join(" · ")}
                </span>
              ),
            },
            { id: "total", header: "Total", align: "right", sortValue: (r) => r.total, cell: (r) => <Money value={r.total} />, footer: <Money value={total} /> },
          ]}
          showFooter
          initialSort={{ id: "total", desc: true }}
        />
      </section>

      {openCategory && (
        <Dialog open onOpenChange={(o) => !o && setOpenCategory(null)}>
          <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                {labelOf(openCategory)} · {monthLabel(month)}
              </DialogTitle>
              <DialogDescription>Each record once, for a vehicle assigned to this customer on its date.</DialogDescription>
            </DialogHeader>
            <DataTable<CustomerExpenseItem>
              data={open}
              getRowId={(i) => i.id}
              dense
              pageSize={50}
              showFooter
              columns={[
                { id: "date", header: "Date", sortValue: (i) => i.date, cell: (i) => <span className="num">{formatDate(i.date)}</span>, footer: `${open.length} record${open.length === 1 ? "" : "s"}` },
                { id: "veh", header: "Vehicle", cell: (i) => i.vehicleIds.map(regOf).join(", ") },
                { id: "detail", header: "Details", cell: (i) => <span className="text-xs whitespace-normal text-muted-foreground">{i.detail || "—"}</span> },
                { id: "amount", header: "Amount", align: "right", sortValue: (i) => i.amount, cell: (i) => <Money value={i.amount} />, footer: <Money value={totals.get(openCategory)?.total ?? 0} /> },
              ]}
            />
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
