"use client"

import { useMemo, useState } from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { ReasonField } from "@/components/shared/audit"
import { CreatableSelect } from "@/components/shared/creatable-select"
import { Field } from "@/components/shared/misc"
import { SimpleSelect } from "@/components/shared/simple-select"
import { monthLabel } from "@/domain/diesel"
import { BROKER_PAYMENT_METHODS, allocatedFromPayment, billOutstanding, blankExpense, brokerAccounts, entriesOf, fifoAllocation, isBrokerBill, isMonthLocked, ledgerOrder, paymentAdvance, textKey } from "@/domain/expenses"
import { useAllocateBrokerPayment, useBrokers, useSaveExpense } from "@/lib/api/hooks"
import { PossibleDuplicateError } from "@/lib/api"
import { formatDate, formatINR, round2, todayISO } from "@/lib/format"
import type { Expense } from "@/lib/types"
import type { ExpenseData } from "./expense-data"

type Item = { billId: string; amount: number }
const billLabel = (b: Expense) => (b.entryType === "BROUGHT_FORWARD" ? `Opening balance · ${formatDate(b.date)}` : `${b.billNo ? `Bill ${b.billNo}` : "Bill"} · ${formatDate(b.date)}`)
const money2 = (v: string) => {
  const n = Number(v)
  return v.trim() !== "" && Number.isFinite(n) && n > 0 && round2(n) === n ? n : null
}

/**
 * How a payment settles a broker's bills (owner, 2 Dec 2026): FIFO — oldest bill first, the default — or amounts typed
 * against chosen bills. What isn't allocated stays an advance with the broker. Returns the allocation and its problem.
 */
function useAllocation(d: ExpenseData, broker: string, amount: number) {
  const [mode, setMode] = useState<"FIFO" | "MANUAL">("FIFO")
  const [typed, setTyped] = useState<Record<string, string>>({})
  const bills = useMemo(
    () => (broker ? ledgerOrder(entriesOf(d.expenses, broker).filter(isBrokerBill)).filter((b) => billOutstanding(b, d.allocations) > 0) : []),
    [d.expenses, d.allocations, broker]
  )
  const items: Item[] = mode === "FIFO" ? fifoAllocation(bills, d.allocations, amount) : bills.flatMap((b) => (money2(typed[b.id] ?? "") ? [{ billId: b.id, amount: money2(typed[b.id]!)! }] : []))
  const total = round2(items.reduce((t, i) => t + i.amount, 0))
  const problem =
    mode === "MANUAL"
      ? bills.find((b) => (typed[b.id] ?? "").trim() !== "" && !money2(typed[b.id]!))
        ? "Enter each amount in rupees (up to 2 decimals)"
        : bills.find((b) => (money2(typed[b.id] ?? "") ?? 0) > billOutstanding(b, d.allocations) + 0.005)
          ? "An amount is more than that bill's outstanding"
          : total > amount + 0.005
            ? `Allocated ${formatINR(total)} — more than ${formatINR(amount)}`
            : undefined
      : undefined
  const advance = round2(Math.max(0, amount - total))

  const view = (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">Settle bills</span>
        <div className="inline-flex rounded-md border p-0.5 text-xs" role="radiogroup" aria-label="Allocation">
          {(["FIFO", "MANUAL"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={`rounded px-2.5 py-1 ${mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
              {m === "FIFO" ? "Oldest first (FIFO)" : "Choose bills"}
            </button>
          ))}
        </div>
      </div>
      {bills.length === 0 ? (
        <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">{broker ? "No bill outstanding — the whole payment is an advance with the broker." : "Choose the broker first."}</p>
      ) : (
        <div className="max-h-56 overflow-y-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Bill</th>
                <th className="px-3 py-1.5 text-right font-medium">Outstanding</th>
                <th className="px-3 py-1.5 text-right font-medium">This payment</th>
              </tr>
            </thead>
            <tbody>
              {bills.map((b) => (
                <tr key={b.id} className="border-t">
                  <td className="px-3 py-1.5">{billLabel(b)}</td>
                  <td className="num px-3 py-1.5 text-right">{formatINR(billOutstanding(b, d.allocations))}</td>
                  <td className="num px-3 py-1 text-right">
                    {mode === "FIFO" ? (
                      formatINR(items.find((i) => i.billId === b.id)?.amount ?? 0)
                    ) : (
                      <Input type="number" inputMode="decimal" min={0} step="0.01" className="ml-auto h-7 w-28 text-right" value={typed[b.id] ?? ""} onChange={(e) => setTyped((t) => ({ ...t, [b.id]: e.target.value }))} placeholder="0.00" aria-label={`Amount for ${billLabel(b)}`} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Allocated <span className="num font-medium text-foreground">{formatINR(total)}</span> · kept as advance <span className="num font-medium text-foreground">{formatINR(advance)}</span>
      </p>
    </div>
  )
  return { items, total, advance, problem, view, mode }
}

function ConfirmDialog({ title, lines, pending, onConfirm, onClose }: { title: string; lines: string[]; pending: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Nothing has been saved yet.</DialogDescription>
        </DialogHeader>
        <ul className="space-y-1 text-sm">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            Back
          </Button>
          <Button disabled={pending} onClick={onConfirm}>
            {pending && <Loader2 className="animate-spin" />} Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Add Payment (owner, 2 Dec 2026): a payment to a broker — date, amount, method, reference / voucher, notes — settling
 * bills FIFO or as chosen; what's left is an advance. Confirmed before it is recorded. `payment`: edit that payment's own
 * details (its allocations stay; it can't drop below what it has settled).
 */
export function BrokerPaymentDialog({ d, broker: initial, payment, onClose }: { d: ExpenseData; broker?: string; payment?: Expense; onClose: () => void }) {
  const save = useSaveExpense()
  const brokerList = useBrokers()
  const today = todayISO()
  const [broker, setBroker] = useState(payment?.broker ?? initial ?? "")
  const [date, setDate] = useState(payment?.date ?? today)
  const [amount, setAmount] = useState(payment ? String(payment.paidAmount) : "")
  const [method, setMethod] = useState(payment?.paymentMode ?? "")
  const [reference, setReference] = useState(payment?.paymentReference ?? "")
  const [remarks, setRemarks] = useState(payment?.remarks ?? "")
  const [reason, setReason] = useState("")
  const [tried, setTried] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // Idempotency (Phase 2B): one key per opening of Add Payment, re-sent on retry and with the confirmations below.
  const [requestId] = useState(() => (payment ? null : crypto.randomUUID()))
  // A payment with the same broker, date and amount already exists: the user confirms it's another payment (§5.4).
  const [twin, setTwin] = useState<string | null>(null)
  const value = money2(amount) ?? 0
  const alloc = useAllocation(d, payment ? "" : broker, value)
  const allocated = payment ? allocatedFromPayment(payment.id, d.allocations) : 0
  const account = brokerAccounts(d.expenses.filter((x) => x.id !== payment?.id), d.allocations).find((a) => a.key === textKey(broker))
  // Brokers in the list, those with money owed first.
  const options = useMemo(() => {
    const accounts = new Map(brokerAccounts(d.expenses, d.allocations).map((a) => [a.key, a]))
    return [...new Set([...(brokerList.data ?? []).map((b) => b.name), ...(payment ? [payment.broker] : [])])]
      .map((n) => ({ n, owed: accounts.get(textKey(n))?.outstanding ?? 0 }))
      .sort((a, b) => Number(b.owed > 0) - Number(a.owed > 0) || a.n.localeCompare(b.n))
      .map(({ n, owed }) => ({ value: n, label: `${n} · ${formatINR(owed)} outstanding` }))
  }, [brokerList.data, d.expenses, d.allocations, payment])
  const problems = {
    broker: !broker ? "Choose the broker" : undefined,
    date: !/^\d{4}-\d{2}-\d{2}$/.test(date)
      ? "Enter the payment date"
      : date > today
        ? "The payment date can't be in the future"
        : isMonthLocked(d.monthLocks, "BROKER", date.slice(0, 7))
          ? `${monthLabel(date.slice(0, 7))} is locked in Broker Charges — choose a date in an open month`
          : undefined,
    amount: !money2(amount) ? "Enter the amount paid (up to 2 decimals)" : value < allocated - 0.005 ? `It has settled ${formatINR(allocated)} of bills — it can't be less` : undefined,
    method: !payment && !BROKER_PAYMENT_METHODS.includes(method) ? "Choose the payment method" : undefined,
    alloc: payment ? undefined : alloc.problem,
  }
  const bad = Object.values(problems).some(Boolean)

  const submit = async (confirmSameDay = false) => {
    const data = {
      ...(payment ?? blankExpense("BROKER", date)),
      section: "BROKER" as const,
      entryType: "PAYMENT" as const,
      broker,
      date,
      paymentDate: date,
      amount: 0,
      paidAmount: value,
      paymentMode: method,
      paymentReference: reference,
      remarks,
      ...(requestId ? { requestId } : {}),
    }
    try {
      await save.mutateAsync({ id: payment?.id, version: payment?.updatedAt, data, reason, confirmSameDay, ...(payment || !alloc.items.length ? {} : { allocate: alloc.items }) })
      toast.success(payment ? "Payment saved" : `${formatINR(value)} paid to ${broker} · ${formatINR(alloc.total)} settled on bills, ${formatINR(alloc.advance)} kept as advance`)
      onClose()
    } catch (e) {
      // Another payment with the same broker, date and amount: ask; nothing was saved. Other errors: the hook shows why.
      if (e instanceof PossibleDuplicateError) setTwin(e.duplicate.label)
      setConfirming(false)
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
        <DialogContent className="flex max-h-[92dvh] flex-col sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{payment ? "Edit payment to broker" : "Add Payment"}</DialogTitle>
            <DialogDescription>{payment ? "The payment's own details. The bills it settled stay as they are." : "A payment to a broker. It settles bills — oldest first, or the ones you choose; anything left is kept as an advance."}</DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 gap-3 overflow-y-auto sm:grid-cols-2">
            <Field label="Broker" required error={tried ? problems.broker : undefined} className="sm:col-span-2">
              {payment ? (
                <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">{payment.broker || "No broker named"}</div>
              ) : (
                <CreatableSelect value={options.find((o) => textKey(o.value) === textKey(broker))?.value ?? ""} options={options} onChange={setBroker} placeholder="Search broker…" />
              )}
            </Field>
            {broker && account && (
              <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/30 px-3 py-2 sm:col-span-2">
                <div>
                  <div className="text-xs text-muted-foreground">Outstanding</div>
                  <div className="num font-semibold">{formatINR(account.outstanding)}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Advance with broker</div>
                  <div className="num font-semibold">{formatINR(account.advance)}</div>
                </div>
              </div>
            )}
            <Field label="Payment Date" required error={tried ? problems.date : undefined}>
              <Input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Payment Amount (₹)" required error={tried ? problems.amount : undefined}>
              <Input type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </Field>
            <Field label="Payment Method" required={!payment} error={tried ? problems.method : undefined}>
              <SimpleSelect value={method} onChange={setMethod} options={[...new Set([...BROKER_PAYMENT_METHODS, ...(method ? [method] : [])])].map((m) => ({ value: m, label: m }))} placeholder="Choose the method" />
            </Field>
            <Field label="Reference / Voucher No.">
              <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} placeholder="Optional" autoComplete="off" />
            </Field>
            {!payment && alloc.view}
            {tried && problems.alloc && <p className="text-sm text-destructive sm:col-span-2">{problems.alloc}</p>}
            <Field label="Notes" className="sm:col-span-2">
              <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2} maxLength={500} placeholder="Optional" />
            </Field>
            {payment && <ReasonField value={reason} onChange={setReason} className="sm:col-span-2" />}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={save.isPending}
              onClick={() => {
                setTried(true)
                if (bad) return
                if (payment) void submit()
                else setConfirming(true)
              }}
            >
              {save.isPending && <Loader2 className="animate-spin" />} {payment ? "Save payment" : "Review payment"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirming && (
        <ConfirmDialog
          title={`Record ${formatINR(value)} paid to ${broker}?`}
          lines={[
            `${formatDate(date)} · ${method}${reference ? ` · ${reference}` : ""}`,
            ...alloc.items.map((i) => `${billLabel(d.expenses.find((x) => x.id === i.billId)!)}: ${formatINR(i.amount)}`),
            `Kept as advance: ${formatINR(alloc.advance)}`,
          ]}
          pending={save.isPending}
          onConfirm={() => void submit()}
          onClose={() => setConfirming(false)}
        />
      )}
      {twin && (
        <Dialog open onOpenChange={(o) => !o && !save.isPending && setTwin(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Record another payment?</DialogTitle>
              <DialogDescription>
                {twin.charAt(0).toUpperCase() + twin.slice(1)} is already recorded. Record this as a separate payment of the same amount? Nothing has been saved yet.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={save.isPending} onClick={() => setTwin(null)}>
                Don&apos;t record
              </Button>
              <Button disabled={save.isPending} onClick={async () => { setTwin(null); await submit(true) }}>
                {save.isPending && <Loader2 className="animate-spin" />} Record another payment
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

/** Allocate an existing payment's advance (e.g. a payment recorded before 2 Dec 2026) to the broker's outstanding bills. */
export function AllocatePaymentDialog({ d, payment, onClose }: { d: ExpenseData; payment: Expense; onClose: () => void }) {
  const save = useAllocateBrokerPayment()
  const [requestId] = useState(() => crypto.randomUUID())
  const [tried, setTried] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const left = paymentAdvance(payment, d.allocations)
  const alloc = useAllocation(d, payment.broker, left)
  const problem = alloc.problem ?? (alloc.items.length ? undefined : "Nothing to allocate — no bill of this broker is outstanding")
  const submit = async () => {
    try {
      await save.mutateAsync({ paymentId: payment.id, allocate: alloc.items, requestId })
      toast.success(`${formatINR(alloc.total)} of the payment settled on bills · ${formatINR(alloc.advance)} still an advance`)
      onClose()
    } catch {
      setConfirming(false) // the hook shows why
    }
  }
  return (
    <>
      <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
        <DialogContent className="flex max-h-[92dvh] flex-col sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Allocate payment</DialogTitle>
            <DialogDescription>
              {payment.broker} · {formatDate(payment.date)} · {formatINR(payment.paidAmount)} paid, {formatINR(left)} not yet settled on a bill. The payment itself doesn&apos;t change.
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 gap-3 overflow-y-auto">{alloc.view}</div>
          {tried && problem && <p className="text-sm text-destructive">{problem}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={save.isPending}
              onClick={() => {
                setTried(true)
                if (!problem) setConfirming(true)
              }}
            >
              Review allocation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirming && (
        <ConfirmDialog
          title={`Settle ${formatINR(alloc.total)} of this payment on bills?`}
          lines={[...alloc.items.map((i) => `${billLabel(d.expenses.find((x) => x.id === i.billId)!)}: ${formatINR(i.amount)}`), `Still an advance: ${formatINR(alloc.advance)}`]}
          pending={save.isPending}
          onConfirm={() => void submit()}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  )
}
