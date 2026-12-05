"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { AlertTriangle, BellRing, CalendarClock, CheckCircle2, IndianRupee, Landmark, Upload } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DataTable } from "@/components/shared/data-table"
import { ALL, FilterSelect, SearchBar } from "@/components/shared/filter-bar"
import { EmptyState, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { StatsCard } from "@/components/shared/stats-card"
import { addDays, dueDayOf, EMI_STATUS_LABEL, emiSummary, UPCOMING_DAYS, type EmiLoanView } from "@/domain/emi"
import { isSharedBackend } from "@/lib/api/client"
import { useCan, useToday } from "@/lib/app-state"
import { formatDate, formatINR } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { EmiLoanStatus } from "@/lib/types"
import { useEmiAutoProcess, useEmiData } from "./emi-data"
import { EmiImportDialog } from "./emi-import"

export const STATUS_CLASS: Record<EmiLoanStatus, string> = {
  ACTIVE: "bg-emerald-600 text-white",
  COMPLETED: "bg-slate-500 text-white",
  NEEDS_DETAILS: "bg-amber-500 text-white",
  NEEDS_REVIEW: "bg-red-600 text-white",
}
export function EmiStatusBadge({ status, className }: { status: EmiLoanStatus; className?: string }) {
  return <Badge className={cn("font-normal whitespace-nowrap", STATUS_CLASS[status], className)}>{EMI_STATUS_LABEL[status]}</Badge>
}

type DueWindow = "" | "OVERDUE" | "TODAY" | "7" | "30" | "MONTH"
const DUE_OPTIONS: { value: DueWindow; label: string }[] = [
  { value: "OVERDUE", label: "Overdue (awaiting processing)" },
  { value: "TODAY", label: "Due today" },
  { value: "7", label: "Next 7 days" },
  { value: "30", label: "Next 30 days" },
  { value: "MONTH", label: "This month" },
]

/**
 * Finance → EMI (owner, 5 Dec 2026): the dashboard and the loan register. Every figure is worked out from each loan's
 * terms, deductions and adjustments (domain/emi.ts). Opening the page processes anything due.
 */
export function EmiRegister() {
  const can = useCan()
  const d = useEmiData()
  const today = useToday()
  const [importing, setImporting] = useState(false)
  const [search, setSearch] = useState("")
  const [company, setCompany] = useState("")
  const [status, setStatus] = useState<EmiLoanStatus | "">("")
  const [due, setDue] = useState<DueWindow>("")
  const [day, setDay] = useState("")
  useEmiAutoProcess(true)

  const sum = useMemo(() => emiSummary(d.views, today), [d.views, today])
  const companies = useMemo(() => [...new Set(d.views.map((v) => v.loan.source.company.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })), [d.views])
  const days = useMemo(() => [...new Set(d.views.map((v) => dueDayOf(v.loan.startDate)).filter((x): x is number => x !== null))].sort((a, b) => a - b), [d.views])
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase().replace(/\s+/g, "")
    const inDue = (v: EmiLoanView) => {
      const n = v.state.nextDue
      if (!due) return true
      if (!n || v.state.status !== "ACTIVE") return false
      if (due === "OVERDUE") return n <= today
      if (due === "TODAY") return n === today
      if (due === "MONTH") return n.slice(0, 7) === today.slice(0, 7)
      return n >= today && n <= addDays(today, Number(due))
    }
    return d.views.filter(
      (v) =>
        (!q || [v.loan.source.loanAccountNo, v.loan.source.vehicle, v.loan.source.invoiceNo, v.loan.source.debitAccount].some((x) => x.toLowerCase().replace(/\s+/g, "").includes(q))) &&
        (!company || v.loan.source.company.trim().toLowerCase() === company.toLowerCase()) &&
        (!status || v.state.status === status) &&
        (!day || String(dueDayOf(v.loan.startDate)) === day) &&
        inDue(v)
    )
  }, [d.views, search, company, status, due, day, today])

  if (!can("emi")) return <NoAccess what="EMI" />
  if (isSharedBackend) return <EmptyState icon={CalendarClock} title="EMI is kept on this computer only for now" description="EMI runs on the local ERP (localhost) in this first version — it isn't on the shared database yet." />
  if (!d.ready) return <PageSkeleton />
  const set = (f: (v: string) => void) => (v: string) => f(v === ALL ? "" : v)

  return (
    <div className="space-y-5">
      <PageHeader
        title="EMI"
        meta={<Badge variant="secondary">{d.views.length} loans</Badge>}
        description="Vehicle and business loans: what is outstanding, what the bank debits each month and when. EMIs are deducted automatically on their due date."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/emi-notifications">
                <BellRing /> Notifications
              </Link>
            </Button>
            {can("emi", "create") && (
              <Button onClick={() => setImporting(true)}>
                <Upload /> Import from Excel
              </Button>
            )}
          </>
        }
      />

      {d.views.length === 0 ? (
        <EmptyState
          icon={Landmark}
          title="No EMI loans yet"
          description="Import the loans from the EMI workbook (VISHAL TRANSPORT EMI DETAILS.xlsx, sheet “Pvt ltd loan”). You'll see a preview before anything is saved."
          action={
            can("emi", "create") ? (
              <Button onClick={() => setImporting(true)}>
                <Upload /> Import from Excel
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
            <StatsCard label="Total Outstanding Loan Balance" value={formatINR(sum.outstanding)} hint={`Σ current balance of ${d.views.length - sum.completed} open loans`} icon={IndianRupee} prominent info="Σ each loan's current balance = its initial outstanding balance − every EMI deducted (adjusted amounts where corrected). Completed loans are ₹0." />
            <StatsCard label="Active Loans" value={sum.active} hint={sum.attention ? `${sum.attention} need details or review` : "deducted automatically"} icon={CalendarClock} tone={sum.attention ? "warning" : "default"} />
            <StatsCard label="Completed Loans" value={sum.completed} hint="balance ₹0" icon={CheckCircle2} />
            <StatsCard label="EMI Deductions Made" value={sum.deductions} hint={`${formatINR(sum.deducted)} deducted in total`} icon={Landmark} info="Every EMI the ERP has processed since the import, and their total (at the adjusted amount where one was corrected)." />
            <StatsCard label={`Upcoming (next ${UPCOMING_DAYS} days)`} value={sum.upcoming.count} hint={formatINR(sum.upcoming.amount)} icon={CalendarClock} info={`EMIs of active loans due after today and up to ${formatDate(addDays(today, UPCOMING_DAYS))}: each MIN(monthly debit, outstanding balance).`} />
            <StatsCard label="Overdue, Awaiting Processing" value={sum.overdue.count} hint={sum.overdue.count ? formatINR(sum.overdue.amount) : "none — all processed"} icon={AlertTriangle} tone={sum.overdue.count ? "negative" : "default"} info="Active loans whose next due date is today or earlier. They are deducted automatically while the ERP is open; normally none." />
          </div>

          <section className="space-y-2">
            <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
              <SearchBar value={search} onChange={setSearch} placeholder="Loan account, vehicle, invoice…" className="md:w-72" />
              <FilterSelect value={company || ALL} onChange={set(setCompany)} options={companies.map((c) => ({ value: c, label: c }))} placeholder="Company / reference" allLabel="All companies" />
              <FilterSelect value={status || ALL} onChange={set((v) => setStatus(v as EmiLoanStatus | ""))} options={(Object.keys(EMI_STATUS_LABEL) as EmiLoanStatus[]).map((s) => ({ value: s, label: EMI_STATUS_LABEL[s] }))} placeholder="Status" allLabel="All statuses" />
              <FilterSelect value={due || ALL} onChange={set((v) => setDue(v as DueWindow))} options={DUE_OPTIONS} placeholder="Next due" allLabel="Any due date" />
              <FilterSelect value={day || ALL} onChange={set(setDay)} options={days.map((x) => ({ value: String(x), label: `Debit day ${x}` }))} placeholder="Debit day" allLabel="Every debit day" />
            </div>
          </section>

          <DataTable
            data={shown}
            getRowId={(v) => v.loan.id}
            rowHref={(v) => `/emi/${v.loan.id}`}
            initialSort={{ id: "next", desc: false }}
            showFooter
            emptyMessage="No loan matches the filters."
            mobileColumns={["account", "vehicle", "balance", "next"]}
            cardsBelow="xl"
            columns={[
              {
                id: "account",
                header: "Loan account",
                sortValue: (v) => v.loan.source.loanAccountNo,
                cell: (v) => (
                  <div>
                    <div className="num font-medium">{v.loan.source.loanAccountNo}</div>
                    <div className="text-xs text-muted-foreground">
                      Debit a/c {v.loan.source.debitAccount || "—"}
                      {v.sharedWith > 0 && <span className="ml-1 text-amber-700">· shared by {v.sharedWith + 1} rows</span>}
                    </div>
                  </div>
                ),
                footer: `${shown.length} loan${shown.length === 1 ? "" : "s"}`,
              },
              {
                id: "vehicle",
                header: "Vehicle · Company",
                sortValue: (v) => v.loan.source.vehicle,
                cell: (v) => (
                  <div className="min-w-32 whitespace-normal">
                    <div>{v.loan.source.vehicle || "—"}</div>
                    <div className="text-xs text-muted-foreground">
                      {v.loan.source.company || "—"}
                      {v.loan.source.invoiceNo ? ` · inv ${v.loan.source.invoiceNo}` : ""}
                    </div>
                  </div>
                ),
              },
              { id: "financed", header: "Financed", align: "right", hideOnMobile: true, sortValue: (v) => v.loan.source.financedAmount ?? -1, cell: (v) => <span className="num">{v.loan.source.financedAmount !== null ? formatINR(v.loan.source.financedAmount) : "—"}</span> },
              {
                id: "dates",
                header: "Start · End",
                hideOnMobile: true,
                sortValue: (v) => v.loan.startDate ?? "",
                cell: (v) => (
                  <div className="num text-xs">
                    <div>{v.loan.startDate ? formatDate(v.loan.startDate) : "—"}</div>
                    <div className="text-muted-foreground">{v.loan.source.endDate ? formatDate(v.loan.source.endDate) : "—"}</div>
                  </div>
                ),
              },
              { id: "debit", header: "Monthly debit", align: "right", sortValue: (v) => v.loan.monthlyDebit ?? -1, cell: (v) => <span className="num">{v.loan.monthlyDebit !== null ? formatINR(v.loan.monthlyDebit) : "—"}</span>, footer: <span className="num">{formatINR(shown.reduce((t, v) => t + (v.state.status === "ACTIVE" ? (v.loan.monthlyDebit ?? 0) : 0), 0))}</span> },
              {
                id: "emis",
                header: "EMIs left",
                align: "right",
                sortValue: (v) => v.state.remaining ?? -1,
                cell: (v) => (
                  <div className="num">
                    {v.state.remaining ?? "—"}
                    <span className="text-xs text-muted-foreground"> / {v.loan.emiCount ?? "—"}</span>
                  </div>
                ),
              },
              { id: "initial", header: "Initial balance", align: "right", hideOnMobile: true, sortValue: (v) => v.loan.initialBalance ?? -1, cell: (v) => <span className="num">{v.loan.initialBalance !== null ? formatINR(v.loan.initialBalance) : "—"}</span> },
              {
                id: "balance",
                header: "Outstanding",
                align: "right",
                sortValue: (v) => v.state.balance ?? -1,
                cell: (v) => <span className="num font-medium">{v.state.balance !== null ? formatINR(v.state.balance) : "—"}</span>,
                footer: <span className="num">{formatINR(shown.reduce((t, v) => t + (v.state.status !== "COMPLETED" ? Math.max(0, v.state.balance ?? 0) : 0), 0))}</span>,
              },
              {
                id: "next",
                header: "Next deduction",
                sortValue: (v) => v.state.nextDue ?? "9999",
                cell: (v) => <span className={cn("num", v.state.nextDue && v.state.nextDue <= today && "font-medium text-red-600")}>{v.state.nextDue ? formatDate(v.state.nextDue) : "—"}</span>,
              },
              { id: "status", header: "Status", sortValue: (v) => v.state.status, cell: (v) => <EmiStatusBadge status={v.state.status} /> },
            ]}
          />
        </>
      )}

      {importing && <EmiImportDialog onClose={() => setImporting(false)} />}
    </div>
  )
}
