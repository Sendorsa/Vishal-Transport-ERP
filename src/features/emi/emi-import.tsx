"use client"

import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Upload } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Field } from "@/components/shared/misc"
import { EMI_LAST_COLUMN, EMI_SHEET, type EmiImportPlan, type EmiImportRow, type EmiRowOutcome } from "@/domain/emi"
import { api } from "@/lib/api/client"
import { useEmiImport } from "@/lib/api/hooks"
import { formatDate, formatINR, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

const OUTCOME: Record<EmiRowOutcome, { label: string; className: string }> = {
  ACTIVE: { label: "Import · active", className: "bg-emerald-600 text-white" },
  NEEDS_DETAILS: { label: "Import · needs details", className: "bg-amber-500 text-white" },
  COMPLETED: { label: "Import · completed", className: "bg-slate-500 text-white" },
  INVALID: { label: "Invalid — not imported", className: "bg-red-600 text-white" },
  ALREADY_IMPORTED: { label: "Already imported", className: "bg-muted text-foreground" },
  SKIPPED: { label: "Skipped", className: "bg-muted text-muted-foreground" },
}
type View = "SAMPLE" | "ALL" | "FLAGGED" | "SKIPPED"

/**
 * Import EMI loans (owner, 5 Dec 2026): the workbook's "Pvt ltd loan" sheet, columns A–N, previewed before anything is
 * saved — valid loans, skipped rows and why, missing fields (a blank or invalid column O is flagged for review), shared
 * account numbers, END DATEs that disagree, a sample, and the next due date of each loan once the counts' date is chosen.
 * Each loan's initial balance = its column O (remaining loan balance), as stored. Importing needs the counts' date.
 */
export function EmiImportDialog({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array; token: number } | null>(null)
  const [asOf, setAsOf] = useState("")
  const [view, setView] = useState<View>("SAMPLE")
  const doImport = useEmiImport()
  // The preview is a read (nothing saved): worked out again whenever the file or the counts' date changes.
  const preview = useQuery({
    queryKey: ["emi-import-plan", file?.token, asOf],
    queryFn: () => api.emiLoans.importPlan(file!.bytes, file!.name, asOf || null),
    enabled: !!file,
    retry: false,
    gcTime: 0,
  })
  const plan: EmiImportPlan | null = file ? (preview.data ?? null) : null
  const error = file && preview.error ? (preview.error instanceof Error ? preview.error.message : "The workbook can't be read.") : null
  const loading = !!file && preview.isFetching

  const rows = useMemo(() => {
    if (!plan) return []
    const loans = plan.rows.filter((r) => r.source)
    if (view === "SAMPLE") return loans.filter((r) => r.outcome === "ACTIVE").slice(0, 10)
    if (view === "FLAGGED") return loans.filter((r) => r.outcome !== "ACTIVE" || r.warnings.length)
    if (view === "SKIPPED") return plan.rows.filter((r) => r.outcome === "SKIPPED")
    return plan.rows
  }, [plan, view])

  const dueNow = plan?.rows.reduce((t, r) => t + (r.outcome === "ACTIVE" ? r.dueNow : 0), 0) ?? 0
  const canImport = !!plan && !!asOf && plan.counts.toImport > 0 && !doImport.isPending
  const submit = async () => {
    if (!file || !plan) return
    const r = await doImport.mutateAsync({ bytes: file.bytes, file: file.name, countsAsOf: asOf })
    toast.success(`${r.imported} loan${r.imported === 1 ? "" : "s"} imported${r.processed ? ` · ${r.processed} due EMI${r.processed === 1 ? "" : "s"} deducted` : ""}`)
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Import EMI loans</DialogTitle>
          <DialogDescription>
            Reads only the “{EMI_SHEET}” sheet, columns A–{EMI_LAST_COLUMN}. Nothing is saved until you press Import.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="EMI workbook (.xlsx)" required htmlFor="emi-file">
            <Input
              id="emi-file"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                setFile(f ? { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), token: Date.now() } : null)
              }}
            />
          </Field>
          <Field label="PENDING EMI counts are as of" required htmlFor="emi-asof" hint="The sheet doesn't say. The next due date of each loan is its first debit day after this date.">
            <Input id="emi-asof" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
        </div>

        {loading && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Reading the workbook…
          </p>
        )}
        {error && <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}

        {plan && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              <Count label="Valid loans to import" value={plan.counts.toImport} hint={`${plan.counts.ACTIVE} active · ${plan.counts.NEEDS_DETAILS} need details · ${plan.counts.COMPLETED} completed`} strong />
              <Count label="Skipped rows" value={plan.counts.SKIPPED} hint="titles, headers, TOTAL rows, blank text" />
              <Count label="Invalid rows" value={plan.counts.INVALID} hint="not imported — see the reasons" tone={plan.counts.INVALID ? "bad" : undefined} />
              <Count label="Already imported" value={plan.counts.ALREADY_IMPORTED} hint="same sheet row and account" />
            </div>
            <div className="rounded-lg border p-3 text-xs">
              <p>
                <FileSpreadsheet className="mr-1 inline size-3.5" />
                {plan.file} · sheet “{plan.sheet}” (also in the workbook, not read: {plan.sheets.filter((s) => s !== plan.sheet).join(", ") || "—"}) · {plan.counts.scanned} rows with content
              </p>
              <p className="mt-1">
                Σ monthly AMOUNT of the loan rows <span className="num font-medium">{formatINR(plan.totals.monthlyDebits)}</span>
                {plan.totals.grandTotal !== null && (
                  <>
                    {" "}· sheet GRAND TOTAL <span className="num font-medium">{formatINR(plan.totals.grandTotal)}</span>{" "}
                    {plan.totals.grandTotal === plan.totals.monthlyDebits ? <span className="text-emerald-700">✓ equal</span> : <span className="text-red-600">≠ different</span>}
                  </>
                )}
              </p>
              <p className="mt-1">
                Initial balances = column O (remaining loan balance), as stored: Σ <span className="num font-medium">{formatINR(plan.totals.balances)}</span>
                {plan.totals.sheetBalanceTotal !== null && (
                  <>
                    {" "}· sheet total of column O <span className="num font-medium">{formatINR(plan.totals.sheetBalanceTotal)}</span>{" "}
                    {plan.totals.sheetBalanceTotal === plan.totals.balances ? <span className="text-emerald-700">✓ equal</span> : <span className="text-red-600">≠ different — check the flagged rows</span>}
                  </>
                )}
              </p>
              {plan.sharedAccounts.length > 0 && (
                <p className="mt-1">
                  <AlertTriangle className="mr-1 inline size-3.5 text-amber-600" />
                  {plan.sharedAccounts.length} account number{plan.sharedAccounts.length === 1 ? " is" : "s are"} on more than one row — each row imports as its own loan:{" "}
                  {plan.sharedAccounts.map((s) => `${s.account} (rows ${s.rows.join(", ")})`).join("; ")}
                </p>
              )}
              {asOf ? (
                dueNow > 0 && (
                  <p className="mt-1 font-medium text-amber-700">
                    {dueNow} EMI{dueNow === 1 ? " is" : "s are"} already due by today and will be deducted straight after the import (each with its notification).
                  </p>
                )
              ) : (
                <p className="mt-1 font-medium text-amber-700">Choose the date the PENDING EMI counts were as of to see each loan&apos;s next due date.</p>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5" role="tablist">
              {(
                [
                  ["SAMPLE", `Sample (first 10 active)`],
                  ["FLAGGED", `Needs a look (${plan.rows.filter((r) => r.source && (r.outcome !== "ACTIVE" || r.warnings.length)).length})`],
                  ["SKIPPED", `Skipped (${plan.counts.SKIPPED})`],
                  ["ALL", `All rows (${plan.rows.length})`],
                ] as [View, string][]
              ).map(([k, l]) => (
                <Button key={k} size="sm" variant={view === k ? "secondary" : "ghost"} className="h-7" onClick={() => setView(k)} role="tab" aria-selected={view === k}>
                  {l}
                </Button>
              ))}
            </div>
            <PreviewTable rows={rows} />


          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={!canImport}>
            {doImport.isPending ? <Loader2 className="animate-spin" /> : <Upload />} Import {plan ? plan.counts.toImport : ""} loan{plan?.counts.toImport === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Count({ label, value, hint, strong, tone }: { label: string; value: number; hint: string; strong?: boolean; tone?: "bad" }) {
  return (
    <div className={cn("rounded-lg border p-2.5", strong && "border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/10", tone === "bad" && "border-red-300")}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="num text-xl font-semibold">{value}</div>
      <div className="text-[11px] text-muted-foreground">{hint}</div>
    </div>
  )
}

function PreviewTable({ rows }: { rows: EmiImportRow[] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">No rows here.</p>
  return (
    <div className="max-h-80 overflow-auto rounded-lg border">
      <table className="w-full min-w-[980px] text-xs">
        <thead className="sticky top-0 bg-muted text-left">
          <tr>
            {["Row", "SL", "Loan account", "Vehicle / description", "Company", "Start", "Pending EMI (K)", "Monthly debit (L)", "Financed (F)", "Balance (O)", "Next due", "Outcome", "Notes"].map((h) => (
              <th key={h} className="px-2 py-1.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r) => (
            <tr key={r.row} className="align-top">
              <td className="num px-2 py-1">{r.row}</td>
              <td className="num px-2 py-1">{r.serialNo ?? "—"}</td>
              <td className="num px-2 py-1 font-medium">{r.source?.loanAccountNo || "—"}</td>
              <td className="px-2 py-1">{r.source?.vehicle || "—"}</td>
              <td className="px-2 py-1">{r.source?.company || "—"}</td>
              <td className="num px-2 py-1">{r.source?.startDate ? formatDate(r.source.startDate) : "—"}</td>
              <td className="num px-2 py-1 text-right">{r.source?.pendingEmi ?? "—"}</td>
              <td className="num px-2 py-1 text-right">{r.source?.amount != null ? formatINR(r.source.amount) : "—"}</td>
              <td className="num px-2 py-1 text-right">{r.source?.financedAmount != null ? formatINR(r.source.financedAmount) : "—"}</td>
              <td className="num px-2 py-1 text-right font-medium">{r.terms?.initialBalance != null ? formatINR(r.terms.initialBalance) : <span className="text-red-700">—</span>}</td>
              <td className="num px-2 py-1">
                {r.terms?.firstDueDate ? formatDate(r.terms.firstDueDate) : "—"}
                {r.dueNow > 0 && <div className="text-amber-700">{formatNumber(r.dueNow)} due now</div>}
              </td>
              <td className="px-2 py-1">
                <Badge className={cn("whitespace-nowrap font-normal", OUTCOME[r.outcome].className)}>{OUTCOME[r.outcome].label}</Badge>
              </td>
              <td className="max-w-72 px-2 py-1 whitespace-normal">
                {r.reasons.map((x) => (
                  <div key={x} className={r.outcome === "SKIPPED" || r.outcome === "ALREADY_IMPORTED" ? "text-muted-foreground" : "text-red-700"}>
                    {x}
                  </div>
                ))}
                {r.warnings.map((x) => (
                  <div key={x} className="text-amber-700">
                    {x}
                  </div>
                ))}
                {!r.reasons.length && !r.warnings.length && <CheckCircle2 className="size-3.5 text-emerald-600" aria-label="No issues" />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
