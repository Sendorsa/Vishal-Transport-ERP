"use client"

import { useMemo, useState } from "react"
import { HandCoins, IndianRupee, ReceiptText, Wallet } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DataTable, type Column } from "@/components/shared/data-table"
import { StatsCard } from "@/components/shared/stats-card"
import { StatusBadge } from "@/components/shared/status-badge"
import { BILL_STATUS_LABEL, allocatedFromPayment, allocatedToBill, billOutstanding, billStatus, brokerAccounts, duesPending, entriesOf, isBrokerBill, isBrokerPayment, ledgerOrder, paymentAdvance, type BrokerAccount } from "@/domain/expenses"
import { formatDate, formatINR, round2 } from "@/lib/format"
import type { Expense } from "@/lib/types"
import type { ExpenseData } from "./expense-data"

export const BILL_TONE = { PAID: "green", PARTIAL: "amber", CREDIT: "red" } as const

/** Broker Charges → Outstanding (owner, 2 Dec 2026): every broker's position today — all bills and payments, any month. */
export function BrokerOutstandingTab({ d, broker }: { d: ExpenseData; broker: string }) {
  const [open, setOpen] = useState<BrokerAccount | null>(null)
  const accounts = useMemo(() => brokerAccounts(d.expenses, d.allocations).filter((a) => !broker || a.key === broker), [d.expenses, d.allocations, broker])
  const sum = (k: keyof Pick<BrokerAccount, "charges" | "payments" | "outstanding" | "advance" | "settled">) => round2(accounts.reduce((t, a) => t + a[k], 0))
  const columns: Column<BrokerAccount>[] = [
    { id: "broker", header: "Broker", sortValue: (a) => a.broker, cell: (a) => <span className="font-medium">{a.broker}</span>, footer: `${accounts.length} broker${accounts.length === 1 ? "" : "s"}` },
    { id: "charges", header: "Total Charges", align: "right", sortValue: (a) => a.charges, cell: (a) => <span className="num">{formatINR(a.charges)}</span>, footer: <span className="num">{formatINR(sum("charges"))}</span> },
    { id: "settled", header: "Total Payments Allocated", align: "right", sortValue: (a) => a.settled, cell: (a) => <span className="num">{formatINR(a.settled)}</span>, footer: <span className="num">{formatINR(sum("settled"))}</span> },
    { id: "outstanding", header: "Outstanding", align: "right", sortValue: (a) => a.outstanding, cell: (a) => <span className="num font-medium">{formatINR(a.outstanding)}</span>, footer: <span className="num">{formatINR(sum("outstanding"))}</span> },
    { id: "advance", header: "Advance", align: "right", sortValue: (a) => a.advance, cell: (a) => <span className="num">{formatINR(a.advance)}</span>, footer: <span className="num">{formatINR(sum("advance"))}</span> },
    { id: "act", header: "", align: "right", cell: (a) => <Button size="sm" variant="ghost" onClick={() => setOpen(a)}>History</Button> },
  ]
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard label="Total Broker Charges" value={formatINR(sum("charges"))} icon={ReceiptText} hint="All bills and opening balances, any date" info="Σ bill amounts + opening balances of the brokers shown." />
        <StatsCard label="Total Payments Made" value={formatINR(sum("payments"))} icon={IndianRupee} hint="All payments to brokers, any date" info="Σ payments to the brokers shown (allocated or not). Amount Paid recorded on older bills is not a payment and isn't counted here." />
        <StatsCard label="Total Outstanding" value={formatINR(duesPending(d.expenses, d.allocations, broker))} icon={Wallet} hint="Still owed on bills, as of today" info="Σ per bill: amount − Amount Paid recorded on an older bill − payments allocated to it. Advances are not deducted — they show separately." />
        <StatsCard label="Total Vendor Advances" value={formatINR(sum("advance"))} icon={HandCoins} hint="Paid but not yet allocated to a bill" info="Σ per payment: amount − allocated to bills. Includes payments recorded before 2 Dec 2026, which were never allocated." />
      </div>
      <DataTable data={accounts} getRowId={(a) => a.key} columns={columns} showFooter emptyMessage="No broker bills or payments yet." mobileColumns={["broker", "outstanding", "advance"]} />
      {open && <BrokerHistory d={d} account={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

/** One broker's full history: each bill with what settled it, each payment with where it went. */
function BrokerHistory({ d, account, onClose }: { d: ExpenseData; account: BrokerAccount; onClose: () => void }) {
  const all = ledgerOrder(entriesOf(d.expenses, account.broker))
  const byId = new Map(d.expenses.map((x) => [x.id, x]))
  const billName = (b?: Expense) => (!b ? "—" : b.entryType === "BROUGHT_FORWARD" ? "Opening balance" : b.billNo ? `Bill ${b.billNo}` : `Bill of ${formatDate(b.date)}`)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{account.broker}</DialogTitle>
          <DialogDescription>
            Outstanding {formatINR(account.outstanding)} · Advance {formatINR(account.advance)} · Charges {formatINR(account.charges)} · Payments {formatINR(account.payments)}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-1 overflow-y-auto text-sm">
          {all.map((x) =>
            isBrokerBill(x) ? (
              <div key={x.id} className="rounded-md border px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="num">{formatDate(x.date)}</span> · {billName(x)} {x.description && <span className="text-muted-foreground">· {x.description}</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="num font-medium">{formatINR(x.amount)}</span>
                    <StatusBadge status={billStatus(x, d.allocations)} label={BILL_STATUS_LABEL[billStatus(x, d.allocations)]} tone={BILL_TONE[billStatus(x, d.allocations)]} />
                  </span>
                </div>
                <div className="text-xs text-muted-foreground">
                  Settled {formatINR(round2(x.paidAmount + allocatedToBill(x.id, d.allocations)))}
                  {x.paidAmount > 0 && ` (${formatINR(x.paidAmount)} recorded on the bill)`} · outstanding {formatINR(billOutstanding(x, d.allocations))}
                </div>
              </div>
            ) : isBrokerPayment(x) ? (
              <div key={x.id} className="rounded-md border bg-muted/30 px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="num">{formatDate(x.date)}</span> · Payment{x.paymentMode && ` · ${x.paymentMode}`}{x.paymentReference && ` · ${x.paymentReference}`}
                  </span>
                  <span className="num font-medium">− {formatINR(x.paidAmount)}</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  {d.allocations
                    .filter((a) => a.paymentId === x.id)
                    .map((a) => `${billName(byId.get(a.billId))}: ${formatINR(a.amount)}`)
                    .join(" · ") || "Not allocated to a bill"}
                  {allocatedFromPayment(x.id, d.allocations) > 0 && paymentAdvance(x, d.allocations) > 0 && ` · advance ${formatINR(paymentAdvance(x, d.allocations))}`}
                  {allocatedFromPayment(x.id, d.allocations) === 0 && ` · advance ${formatINR(paymentAdvance(x, d.allocations))}`}
                </div>
              </div>
            ) : null
          )}
          {!all.length && <p className="text-muted-foreground">No entries.</p>}
        </div>
      </DialogContent>
    </Dialog>
  )
}

