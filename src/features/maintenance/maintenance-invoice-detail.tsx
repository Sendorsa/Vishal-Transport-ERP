"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Download, ExternalLink, FileText, ImageIcon, Lock, Pencil, Printer, Trash2, Wrench } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { DeleteDialog, monthLockedReason } from "@/components/shared/row-actions"
import { monthLabel } from "@/domain/diesel"
import { formatBytes, invoiceActions, OFFICE_LABEL, type MaintenanceAttachment } from "@/domain/maintenance"
import { canEditMonth } from "@/domain/month-lock"
import { isSharedBackend } from "@/lib/api/client"
import { maintenanceFileUrl, useRemoveMaintenanceFile } from "@/lib/api/hooks"
import { useCan, useRole } from "@/lib/app-state"
import { formatDate, formatINR, formatNumber, todayISO } from "@/lib/format"
import { useMaintenanceData } from "./maintenance-data"
import { DeleteMaintenanceInvoiceDialog } from "./maintenance-delete-dialog"
import { MaintenanceInvoiceDialog } from "./maintenance-invoice-form"

const kindOf = (a: MaintenanceAttachment) => (a.mimeType === "application/pdf" ? "PDF" : a.mimeType === "image/png" ? "PNG" : "JPG")

/** One maintenance bill, print-friendly (the Tyre invoice page's layout), with its bill files. */
export function MaintenanceInvoiceDetail({ id, fromSheet }: { id: string; fromSheet: boolean }) {
  const can = useCan()
  const [role] = useRole()
  const router = useRouter()
  const d = useMaintenanceData()
  const removeFile = useRemoveMaintenanceFile()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [viewing, setViewing] = useState<{ file: MaintenanceAttachment; url: string } | null>(null)
  const [removing, setRemoving] = useState<MaintenanceAttachment | null>(null)

  if (!can("maintenance")) return <NoAccess what="Maintenance" />
  if (!d.ready) return <PageSkeleton />
  const v = d.views.find((x) => x.id === id)
  const back = fromSheet ? "/maintenance/monthly-sheet" : "/maintenance"
  const backLabel = fromSheet ? "Monthly Sheet" : "Maintenance"
  if (!v)
    return (
      <EmptyState
        icon={Wrench}
        title="Bill not found"
        description="It may have been deleted."
        action={
          <Button asChild variant="outline">
            <Link href={back}>Back to {backLabel}</Link>
          </Button>
        }
      />
    )

  const t = v.totals
  const may = invoiceActions((a) => can("maintenance", a))
  const open = canEditMonth(role, v.date.slice(0, 7), todayISO(), d.locks)
  const locked = (may.edit || may.delete) && !open ? monthLockedReason(monthLabel(v.date.slice(0, 7))) : null
  const half = v.taxRate / 2
  const show = async (a: MaintenanceAttachment, download = false) => {
    try {
      const url = await maintenanceFileUrl(a.storagePath, download ? a.fileName : undefined)
      if (download || a.mimeType === "application/pdf") window.open(url, "_blank", "noopener")
      else setViewing({ file: a, url })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }
  const head: [string, React.ReactNode][] = [
    ["Invoice number", v.invoiceNo],
    ["Invoice date", formatDate(v.date)],
    ["Supplier / Workshop", v.supplierNow ? `${v.supplierName} (now “${v.supplierNow}”)` : v.supplierName],
    ["Vehicle", v.regNo],
    ["Vehicle type", v.vehicleType || "—"],
    ["Company", v.office ? OFFICE_LABEL : v.company],
    ["Service KM", `${formatNumber(v.serviceKm)} km`],
    ["Tax", `${v.taxType === "IGST" ? "IGST" : "SGST + CGST"} · ${formatNumber(v.taxRate, 2)}%`],
    ["Attachments", `${v.attachments.length}`],
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        backHref={back}
        backLabel={backLabel}
        title={`Invoice ${v.invoiceNo}`}
        description={`${v.supplierName} · ${v.regNo} · ${formatDate(v.date)}`}
        actions={
          <>
            <Button variant="outline" onClick={() => window.print()}>
              <Printer /> Print
            </Button>
            {locked ? (
              <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground" title={locked}>
                <Lock className="size-4" /> {locked}
              </span>
            ) : (
              <>
                {may.edit && (
                  <Button variant="outline" onClick={() => setEditing(true)}>
                    <Pencil /> Edit
                  </Button>
                )}
                {may.delete && (
                  <Button variant="outline" className="hover:bg-destructive/10 hover:text-destructive" onClick={() => setDeleting(true)} title="Permanent — can't be undone (Owner / Dev)">
                    <Trash2 /> Delete
                  </Button>
                )}
              </>
            )}
          </>
        }
      />

      <Card className="print-area overflow-x-auto">
        <CardContent className="min-w-[680px] space-y-6 p-6 md:p-8">
          <div className="flex items-start justify-between gap-6">
            <div>
              <div className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">Maintenance invoice</div>
              <div className="text-lg font-semibold">{v.supplierName}</div>
            </div>
            <div className="text-right">
              <div className="text-xs text-muted-foreground">Total</div>
              <div className="num text-2xl font-semibold">{formatINR(t.total)}</div>
            </div>
          </div>

          <dl className="grid grid-cols-3 gap-x-6 gap-y-3 rounded-lg border bg-muted/30 p-4 text-sm">
            {head.map(([k, x]) => (
              <div key={k}>
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="font-medium">{x}</dd>
              </div>
            ))}
          </dl>

          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="w-10 py-2 pr-2 font-medium">#</th>
                <th className="py-2 pr-2 font-medium">Maintenance item</th>
                <th className="py-2 text-right font-medium">Price</th>
              </tr>
            </thead>
            <tbody>
              {v.items.map((i, n) => {
                const now = d.master.get(i.itemId)?.name
                return (
                  <tr key={i.id} className="border-b align-top last:border-b-0">
                    <td className="py-2 pr-2 text-muted-foreground">{n + 1}</td>
                    <td className="py-2 pr-2">
                      <div className="font-medium">{i.itemName}</div>
                      {now && now !== i.itemName && <div className="text-xs text-muted-foreground">now “{now}” in the list</div>}
                    </td>
                    <td className="num py-2 text-right">{formatINR(i.price)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          <div className="flex flex-col-reverse gap-6 sm:flex-row sm:items-start sm:justify-between">
            <dl className="grid flex-1 gap-2 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Remarks</dt>
                <dd>{v.remarks || "—"}</dd>
              </div>
            </dl>
            <div className="w-full space-y-1.5 rounded-lg border p-4 text-sm sm:w-72">
              <Row label={`Base amount · ${v.items.length} item${v.items.length === 1 ? "" : "s"}`} value={t.base} />
              {v.taxType === "IGST" ? (
                <Row label={`IGST ${formatNumber(v.taxRate, 2)}%`} value={t.igst} />
              ) : (
                <>
                  <Row label={`SGST ${formatNumber(half, 2)}%`} value={t.sgst} />
                  <Row label={`CGST ${formatNumber(half, 2)}%`} value={t.cgst} />
                </>
              )}
              {t.discount > 0 && (
                <>
                  <Row label="Total before discount" value={t.beforeDiscount} />
                  <Row label={`Discount${v.discountType === "PERCENT" ? ` ${formatNumber(v.discountValue ?? 0, 2)}%` : ""} (after GST)`} value={-t.discount} />
                </>
              )}
              <div className="flex items-baseline justify-between border-t pt-2">
                <span className="font-semibold">Total</span>
                <span className="num text-lg font-semibold">{formatINR(t.total)}</span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="print:hidden">
        <CardHeader>
          <CardTitle className="text-sm">Bill attachments · {v.attachments.length}</CardTitle>
        </CardHeader>
        <CardContent>
          {v.attachments.length === 0 ? (
            <p className="text-sm text-muted-foreground">{isSharedBackend ? "No bill attached. Add photos or PDFs with Edit." : "No bill attached. Bill files are kept in the shared database's file storage — not in this browser-only workspace."}</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {v.attachments.map((a) => {
                const stored = a.status === "STORED"
                return (
                  <li key={a.id} className="flex items-center gap-3 rounded-lg border p-2">
                    <span className="flex size-12 shrink-0 items-center justify-center rounded-md border bg-muted/40">{a.mimeType === "application/pdf" ? <FileText className="size-6 text-muted-foreground" /> : <ImageIcon className="size-6 text-muted-foreground" />}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{a.fileName}</div>
                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        {kindOf(a)} · {formatBytes(a.sizeBytes)}
                        {!stored && (
                          <Badge variant="outline" className="h-4.5 px-1.5 text-[10px] font-normal" title="The upload didn't finish. It is removed automatically after 24 hours — add the file again.">
                            Upload not finished
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1 flex gap-1">
                        {stored && (
                          <>
                            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => void show(a)}>
                              {a.mimeType === "application/pdf" && <ExternalLink className="size-3" />} {a.mimeType === "application/pdf" ? "Open" : "View"}
                            </Button>
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => void show(a, true)}>
                              <Download className="size-3" /> Download
                            </Button>
                          </>
                        )}
                        {may.removeAttachment && open && (
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs hover:bg-destructive/10 hover:text-destructive" onClick={() => setRemoving(a)}>
                            <Trash2 className="size-3" /> Remove
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted-foreground">Files are stored privately and open through a link that expires after 5 minutes. Removing one (Owner / Dev, with a reason) deletes it permanently.</p>
        </CardContent>
      </Card>

      {viewing && (
        <Dialog open onOpenChange={(o) => !o && setViewing(null)}>
          <DialogContent className="sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="truncate">{viewing.file.fileName}</DialogTitle>
              <DialogDescription>
                {kindOf(viewing.file)} · {formatBytes(viewing.file.sizeBytes)}
              </DialogDescription>
            </DialogHeader>
            <div className="flex max-h-[70vh] items-center justify-center overflow-auto rounded-md bg-muted/40">
              {/* eslint-disable-next-line @next/next/no-img-element -- a private, short-lived Storage link */}
              <img src={viewing.url} alt={viewing.file.fileName} className="max-h-[70vh] w-auto object-contain" />
            </div>
          </DialogContent>
        </Dialog>
      )}
      {removing && (
        <DeleteDialog
          title="Remove this file?"
          record={`${removing.fileName} · ${formatBytes(removing.sizeBytes)} · invoice ${v.invoiceNo}`}
          impact="The file is removed from the bill and deleted permanently. The audit log keeps who removed it, when and why."
          submitLabel="Remove file"
          pending={removeFile.isPending}
          onConfirm={async (reason) => {
            try {
              await removeFile.mutateAsync({ invoiceId: v.id, attachmentId: removing.id, reason })
              toast.success("File removed")
              setRemoving(null)
            } catch {
              // the hook shows the error
            }
          }}
          onClose={() => setRemoving(null)}
        />
      )}
      {editing && <MaintenanceInvoiceDialog invoice={v} onClose={() => setEditing(false)} />}
      {deleting && <DeleteMaintenanceInvoiceDialog invoice={v} onDeleted={() => router.push(back)} onClose={() => setDeleting(false)} />}
    </div>
  )
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="num">{formatINR(value)}</span>
    </div>
  )
}
