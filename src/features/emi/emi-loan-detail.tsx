"use client"

import { useState } from "react"
import { Landmark, Pencil, Scale } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { HistoryButton } from "@/components/shared/audit"
import { FormModal } from "@/components/shared/form-modal"
import { EmptyState, Field, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { SimpleSelect } from "@/components/shared/simple-select"
import { formatAuditTime } from "@/domain/audit"
import { dueDayOf, effectiveAmount, EMI_COLUMNS, EMI_FIELD_LABEL, firstDueAfter, type EmiCorrectable, type EmiLoanView } from "@/domain/emi"
import { isSharedBackend } from "@/lib/api/client"
import { useEmiAdjust, useEmiCorrect, useEmiMarkRead } from "@/lib/api/hooks"
import { useCan } from "@/lib/app-state"
import { formatDate, formatINR } from "@/lib/format"
import type { EmiDeduction, EmiLoan } from "@/lib/types"
import { useEmiAutoProcess, useEmiData } from "./emi-data"
import { NotificationCard } from "./emi-notifications"
import { EmiStatusBadge } from "./emi-register"

const SHEET_HEADERS: Record<string, string> = { A: "—", B: "SL NO", C: "DATE", D: "LOAN ACCOUNT NUMBER", E: "DEBIT ACCOUNT", F: "FINANCED AMOUNT", G: "INVOICE NUMBER", H: "VEHICLE TYPE", I: "START DATE", J: "END DATE", K: "PENDING EMI", L: "AMOUNT", M: "Company / reference", N: "GRAND TOTAL", O: "REMAINING LOAN BALANCE" }

/** One loan: its original sheet row, terms, state, every deduction (with adjustments) and its notifications. */
export function EmiLoanDetail({ id }: { id: string }) {
  const can = useCan()
  const d = useEmiData()
  const markRead = useEmiMarkRead()
  const [correcting, setCorrecting] = useState(false)
  const [adjusting, setAdjusting] = useState<EmiDeduction | null>(null)
  useEmiAutoProcess(true)
  if (!can("emi")) return <NoAccess what="EMI" />
  if (isSharedBackend) return <EmptyState icon={Landmark} title="EMI is kept on this computer only for now" />
  if (!d.ready) return <PageSkeleton />
  const v = d.views.find((x) => x.loan.id === id)
  if (!v) return <EmptyState icon={Landmark} title="Loan not found" description="It may be in another browser — EMI data is kept in this browser only for now." />
  const { loan, state } = v
  const s = loan.source
  const notes = d.notifications.filter((n) => n.loanId === id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const mayEdit = can("emi", "edit")

  return (
    <div className="space-y-5">
      <PageHeader
        backHref="/emi"
        backLabel="EMI"
        title={<span className="num">Loan {s.loanAccountNo}</span>}
        meta={<EmiStatusBadge status={state.status} />}
        description={`${s.vehicle || "—"} · ${s.company || "—"} · sheet “${s.sheet}” row ${s.row}${s.serialNo !== null ? ` (SL NO ${s.serialNo})` : ""}${v.sharedWith ? ` · account shared with ${v.sharedWith} other row${v.sharedWith === 1 ? "" : "s"}` : ""}`}
        actions={
          <>
            <HistoryButton id={loan.id} />
            {mayEdit && (
              <Button variant="outline" onClick={() => setCorrecting(true)}>
                <Pencil /> Correct a value
              </Button>
            )}
          </>
        }
      />
      {state.issues.length > 0 && <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/20 dark:text-amber-200">{state.issues.join(". ")}. Nothing is deducted until it is fixed (Correct a value).</p>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Balance and schedule</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <Fact label="Current outstanding balance" value={state.balance !== null ? formatINR(state.balance) : "—"} strong />
            <Fact label="Initial outstanding balance" value={loan.initialBalance !== null ? formatINR(loan.initialBalance) : "—"} hint={loan.balanceBasis === "SHEET" ? "column O (remaining loan balance), as imported" : loan.balanceBasis === "DERIVED" ? "PENDING EMI × AMOUNT (earlier import)" : "entered by a correction"} />
            <Fact label="Monthly bank debit" value={loan.monthlyDebit !== null ? formatINR(loan.monthlyDebit) : "—"} />
            <Fact label="Total deducted" value={formatINR(state.deducted)} hint={`${state.deductions} EMI${state.deductions === 1 ? "" : "s"}`} />
            <Fact label="EMIs (original → remaining)" value={`${loan.emiCount ?? "—"} → ${state.remaining ?? "—"}`} hint={`pending as of ${formatDate(loan.countsAsOf)}`} />
            <Fact label="Next EMI deduction" value={state.nextDue ? formatDate(state.nextDue) : "—"} hint={loan.startDate ? `debit day ${dueDayOf(loan.startDate)} of each month` : "debit day unknown"} />
            <Fact label="Start date" value={loan.startDate ? formatDate(loan.startDate) : "—"} />
            <Fact label="First EMI after import" value={loan.firstDueDate ? formatDate(loan.firstDueDate) : "—"} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Imported from Excel (unchanged)</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <p className="mb-2 text-xs text-muted-foreground">
              {s.file} · “{s.sheet}” row {s.row} — the values exactly as the sheet stored them (formulas shown)
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              {EMI_COLUMNS.filter((c) => s.cells[c]).map((c) => (
                <div key={c} className="contents">
                  <dt className="text-muted-foreground">
                    {c} · {SHEET_HEADERS[c]}
                  </dt>
                  <dd className="num break-all">
                    {/* Account numbers: their digits (Excel stores a long number as e.g. 2.5720600014309E13). */}
                    {c === "D" ? s.loanAccountNo : c === "E" ? s.debitAccount : (s.cells[c].value ?? "")}
                    {s.cells[c].formula && <span className="text-muted-foreground"> ({s.cells[c].formula})</span>}
                  </dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Deduction history</CardTitle>
        </CardHeader>
        <CardContent>
          {v.deductions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No EMI deducted yet{state.nextDue ? ` — the first is due on ${formatDate(state.nextDue)}` : ""}.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    {["Due date", "Scheduled", "Deducted", "Balance", "EMIs", "Processed", ""].map((h) => (
                      <th key={h} className="px-2 py-1.5 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {[...v.deductions].reverse().map((x) => {
                    const now = effectiveAmount(x, v.adjustments)
                    const adj = v.adjustments.filter((a) => a.deductionId === x.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
                    return (
                      <tr key={x.id} className="align-top">
                        <td className="num px-2 py-1.5">{formatDate(x.dueDate)}</td>
                        <td className="num px-2 py-1.5">{formatINR(x.scheduledAmount)}</td>
                        <td className="num px-2 py-1.5 font-medium">
                          {formatINR(x.amount)}
                          {adj.map((a) => (
                            <div key={a.id} className="text-xs font-normal text-amber-700">
                              adjusted → {formatINR(a.actualAmount)} ({formatAuditTime(a.createdAt)}): {a.reason}
                            </div>
                          ))}
                          {adj.length > 0 && <div className="text-xs font-normal text-muted-foreground">counts as {formatINR(now)}</div>}
                        </td>
                        <td className="num px-2 py-1.5">
                          {formatINR(x.balanceBefore)} → {formatINR(x.balanceAfter)}
                        </td>
                        <td className="num px-2 py-1.5">
                          {x.emisBefore} → {x.emisAfter}
                        </td>
                        <td className="num px-2 py-1.5 text-xs text-muted-foreground">{formatAuditTime(x.processedAt)} · automatic</td>
                        <td className="px-2 py-1.5 text-right">
                          {mayEdit && (
                            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAdjusting(x)} title="The bank debited a different amount: record it (the deduction stays as processed)">
                              <Scale className="size-3.5" /> Adjust
                            </Button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <p className="mt-2 text-xs text-muted-foreground">Processed deductions are never edited or deleted. A different actual debit is recorded as an adjustment (with a reason); the balance follows it.</p>
            </div>
          )}
        </CardContent>
      </Card>

      <section className="space-y-2">
        <h2 className="text-base font-semibold">Notifications for this loan</h2>
        {notes.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet — one is created with every deduction.</p>
        ) : (
          <ul className="space-y-2">
            {notes.map((n) => (
              <NotificationCard key={n.id} n={n} hideLoanLink onRead={() => void markRead.mutateAsync([n.id])} busy={markRead.isPending} />
            ))}
          </ul>
        )}
      </section>

      {correcting && <CorrectDialog view={v} onClose={() => setCorrecting(false)} />}
      {adjusting && <AdjustDialog deduction={adjusting} current={effectiveAmount(adjusting, v.adjustments)} onClose={() => setAdjusting(null)} />}
    </div>
  )
}

function Fact({ label, value, hint, strong }: { label: string; value: string; hint?: string; strong?: boolean }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={strong ? "num text-lg font-semibold" : "num"}>{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  )
}

const current = (l: EmiLoan, f: EmiCorrectable) => l[f]
const shown = (f: EmiCorrectable, x: number | string | null) => (x === null ? "not set" : f === "startDate" ? formatDate(String(x)) : f === "emiCount" ? String(x) : formatINR(Number(x)))

/** An audited correction of one term: previous value, new value, reason — who and when are the audit trail's. */
function CorrectDialog({ view, onClose }: { view: EmiLoanView; onClose: () => void }) {
  const correct = useEmiCorrect()
  const [field, setField] = useState<EmiCorrectable>(view.state.status === "NEEDS_DETAILS" && !view.loan.startDate ? "startDate" : "initialBalance")
  const [value, setValue] = useState("")
  const [reason, setReason] = useState("")
  const before = current(view.loan, field)
  const firstDue = field === "startDate" && value && !view.deductions.length ? firstDueAfter(view.loan.countsAsOf, dueDayOf(value)!) : null
  return (
    <FormModal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Correct a loan value"
      description="The correction is saved with its reason, the previous and new value, who and when (History). Processed deductions are never changed."
      submitLabel="Save correction"
      pending={correct.isPending}
      submitDisabled={!value.trim() || reason.trim().length < 3}
      onSubmit={async () => {
        await correct.mutateAsync({ id: view.loan.id, field, value: field === "startDate" ? value : Number(value), reason })
        toast.success(`${EMI_FIELD_LABEL[field]} corrected`)
        onClose()
      }}
    >
      <Field label="Value to correct" required>
        <SimpleSelect value={field} onChange={(f) => (setField(f as EmiCorrectable), setValue(""))} options={(Object.keys(EMI_FIELD_LABEL) as EmiCorrectable[]).map((f) => ({ value: f, label: EMI_FIELD_LABEL[f] }))} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Previous value">
          <Input value={shown(field, before)} readOnly disabled />
        </Field>
        <Field label="New value" required hint={firstDue ? `First EMI after the import date: ${formatDate(firstDue)}${firstDue <= new Date().toISOString().slice(0, 10) ? " — already due: deducted when you save" : ""}` : undefined}>
          {field === "startDate" ? <Input type="date" value={value} onChange={(e) => setValue(e.target.value)} /> : <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder={field === "emiCount" ? "e.g. 12" : "₹"} />}
        </Field>
      </div>
      <Field label="Reason for the correction" required hint="At least 3 characters — kept in the loan's history.">
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="e.g. Balance as per the bank statement of 30-11-2026" />
      </Field>
    </FormModal>
  )
}

/** The amount the bank actually debited for a processed EMI — an adjustment; the deduction itself stays as processed. */
function AdjustDialog({ deduction, current, onClose }: { deduction: EmiDeduction; current: number; onClose: () => void }) {
  const adjust = useEmiAdjust()
  const [amount, setAmount] = useState("")
  const [reason, setReason] = useState("")
  return (
    <FormModal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Adjust the ${formatDate(deduction.dueDate)} EMI`}
      description={`Processed as ${formatINR(deduction.amount)}${current !== deduction.amount ? `, now ${formatINR(current)}` : ""}. Record what the bank actually debited; the original deduction is kept.`}
      submitLabel="Record adjustment"
      pending={adjust.isPending}
      submitDisabled={!amount.trim() || reason.trim().length < 3}
      onSubmit={async () => {
        await adjust.mutateAsync({ deductionId: deduction.id, actualAmount: Number(amount), reason })
        toast.success("Adjustment recorded")
        onClose()
      }}
    >
      <Field label="Amount actually debited (₹)" required>
        <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(current)} />
      </Field>
      <Field label="Reason" required hint="At least 3 characters — kept with the adjustment.">
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="e.g. EMI bounced — bank statement shows ₹0" />
      </Field>
    </FormModal>
  )
}
