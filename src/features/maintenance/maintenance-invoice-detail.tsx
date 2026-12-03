"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Pencil, Printer, Trash2, Wrench } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { DeleteDialog } from "@/components/shared/row-actions"
import { formatBytes, invoiceActions, OFFICE_LABEL, type MaintenanceAttachment } from "@/domain/maintenance"
import { useCan } from "@/lib/app-state"
import { formatDate, formatINR, formatNumber } from "@/lib/format"
import { useMaintenanceActions, useMaintenanceData } from "./maintenance-data"
import { MaintenanceInvoiceDialog } from "./maintenance-invoice-form"
import { PrototypeBadge } from "./maintenance-register"
import { ArchiveMaintenanceInvoiceDialog, DeleteMaintenanceInvoiceDialog, RestoreMaintenanceInvoiceDialog } from "./maintenance-status-dialogs"
import { SAMPLE_PDF, samplePdfUrl } from "./prototype-store"

/** A file's address: the prototype's local object URL (or the sample PDF). The real module: a private 5-minute link. */
const urlOf = (a: MaintenanceAttachment) => (a.url === SAMPLE_PDF ? samplePdfUrl() : a.url)

/** One maintenance invoice, print-friendly (the Tyre invoice page's layout), with its attachments. */
export function MaintenanceInvoiceDetail({ id, fromSheet }: { id: string; fromSheet: boolean }) {
  const can = useCan()
  const router = useRouter()
  const d = useMaintenanceData()
  const act = useMaintenanceActions()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const [removing, setRemoving] = useState<MaintenanceAttachment | null>(null)

  if (!can("maintenance")) return <NoAccess what="Maintenance" />
  if (!d.ready) return <PageSkeleton />
  const v = d.views.find((x) => x.id === id)
  // An archived invoice is found under Maintenance → Archived (it's in no Monthly Sheet).
  const back = v?.status === "ARCHIVED" ? "/maintenance?view=archived" : fromSheet ? "/maintenance/monthly-sheet" : "/maintenance"
  const backLabel = v?.status === "ARCHIVED" ? "Archived invoices" : fromSheet ? "Monthly Sheet" : "Maintenance"
  if (!v)
    return (
      <EmptyState
        icon={Wrench}
        title="Invoice not found"
        description="It may have been deleted — or it was added in the prototype before the page was reloaded (prototype data lives in this tab only)."
        action={
          <Button asChild variant="outline">
            <Link href={back}>Back to {backLabel}</Link>
          </Button>
        }
      />
    )

  const t = v.totals
  const may = invoiceActions(v, (a) => can("maintenance", a))
  const half = v.taxRate / 2
  const images = v.attachments.filter((a) => a.mimeType !== "application/pdf")
  const open = (a: MaintenanceAttachment) => {
    if (a.mimeType === "application/pdf") window.open(urlOf(a), "_blank", "noopener")
    else setViewing(images.findIndex((x) => x.id === a.id))
  }
  const head: [string, React.ReactNode][] = [
    ["Invoice number", v.invoiceNo],
    ["Invoice date", formatDate(v.date)],
    ["Supplier / Workshop", v.supplierNow ? `${v.supplierName} (now “${v.supplierNow}”)` : v.supplierName],
    ["Vehicle", `${v.regNo}`],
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
        meta={
          <>
            {v.status === "ARCHIVED" && (
              <Badge variant="outline" className="gap-1 font-normal">
                <Archive className="size-3" /> Archived
              </Badge>
            )}
            <PrototypeBadge />
          </>
        }
        actions={
          <>
            <Button variant="outline" onClick={() => window.print()}>
              <Printer /> Print
            </Button>
            {may.restore && (
              <Button onClick={() => setRestoring(true)}>
                <ArchiveRestore /> Restore
              </Button>
            )}
            {may.edit && (
              <Button variant="outline" onClick={() => setEditing(true)}>
                <Pencil /> Edit
              </Button>
            )}
            {may.archive && (
              <Button variant="outline" onClick={() => setArchiving(true)} title="Out of the register and every total — kept, restorable">
                <Archive /> Archive
              </Button>
            )}
            {may.delete && (
              <Button variant="outline" className="hover:bg-destructive/10 hover:text-destructive" onClick={() => setDeleting(true)} title="Permanent — can't be undone (Owner / Dev)">
                <Trash2 /> Delete permanently
              </Button>
            )}
          </>
        }
      />

      {v.status === "ARCHIVED" && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-amber-300/70 bg-amber-50 px-3 py-2 text-sm text-amber-900 print:hidden dark:bg-amber-950/40 dark:text-amber-200">
          <Archive className="size-4 shrink-0" />
          <span>
            Archived{v.archivedAt ? ` on ${formatDate(v.archivedAt.slice(0, 10))}` : ""}
            {v.archiveReason ? ` — “${v.archiveReason}”` : ""}. It is out of the register, the Monthly Sheet and every total; its items, amounts and attachments are kept unchanged.
            {may.restore ? " Restore it to bring it back." : ""}
          </span>
        </p>
      )}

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
            <p className="text-sm text-muted-foreground">No bill attached. Add photos or PDFs with Edit.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {v.attachments.map((a) => {
                const pdf = a.mimeType === "application/pdf"
                return (
                  <li key={a.id} className="flex items-center gap-3 rounded-lg border p-2">
                    <button type="button" onClick={() => open(a)} className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40" aria-label={`${pdf ? "Open" : "View"} ${a.fileName}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- local previews (object / data URLs) */}
                      {pdf ? <FileText className="size-7 text-muted-foreground" /> : <img src={urlOf(a)} alt={a.fileName} className="size-full object-cover" />}
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{a.fileName}</div>
                      <div className="text-xs text-muted-foreground">
                        {pdf ? "PDF" : a.mimeType === "image/png" ? "PNG" : "JPG"} · {formatBytes(a.sizeBytes)}
                      </div>
                      <div className="mt-1 flex gap-1">
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => open(a)}>
                          {pdf ? <ExternalLink className="size-3" /> : null} {pdf ? "Open" : "View"}
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" asChild>
                          <a href={urlOf(a)} download={a.fileName}>
                            <Download className="size-3" /> Download
                          </a>
                        </Button>
                        {may.removeAttachment && (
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
          <p className="mt-3 text-xs text-muted-foreground">
            Prototype: files open from this browser only. In the live module they are stored privately and open through a link that expires after 5 minutes; removing one (Owner / Dev, with a reason) deletes it permanently.
          </p>
        </CardContent>
      </Card>

      {viewing !== null && images[viewing] && (
        <Dialog open onOpenChange={(o) => !o && setViewing(null)}>
          <DialogContent className="sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="truncate">{images[viewing].fileName}</DialogTitle>
              <DialogDescription>
                {viewing + 1} of {images.length} · {formatBytes(images[viewing].sizeBytes)}
              </DialogDescription>
            </DialogHeader>
            <div className="flex max-h-[70vh] items-center justify-center overflow-auto rounded-md bg-muted/40">
              {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
              <img src={urlOf(images[viewing])} alt={images[viewing].fileName} className="max-h-[70vh] w-auto object-contain" />
            </div>
            {images.length > 1 && (
              <div className="flex justify-between">
                <Button variant="outline" size="sm" onClick={() => setViewing((viewing - 1 + images.length) % images.length)}>
                  <ChevronLeft /> Previous
                </Button>
                <Button variant="outline" size="sm" onClick={() => setViewing((viewing + 1) % images.length)}>
                  Next <ChevronRight />
                </Button>
              </div>
            )}
          </DialogContent>
        </Dialog>
      )}
      {removing && (
        <DeleteDialog
          title="Remove this attachment?"
          record={`${removing.fileName} · ${formatBytes(removing.sizeBytes)} · invoice ${v.invoiceNo}`}
          impact="The file is removed from the invoice and permanently deleted (Owner / Dev only in the live module). Prototype: removed from the demo data only."
          submitLabel="Remove attachment"
          onConfirm={async (reason) => {
            try {
              act.removeAttachment(v.id, removing.id, reason)
              toast.success("Attachment removed (prototype demo data)")
              setRemoving(null)
            } catch (e) {
              toast.error(e instanceof Error ? e.message : String(e))
            }
          }}
          onClose={() => setRemoving(null)}
        />
      )}
      {editing && <MaintenanceInvoiceDialog invoice={v} onClose={() => setEditing(false)} />}
      {deleting && <DeleteMaintenanceInvoiceDialog invoice={v} onDeleted={() => router.push(back)} onClose={() => setDeleting(false)} />}
      {archiving && <ArchiveMaintenanceInvoiceDialog invoice={v} onClose={() => setArchiving(false)} />}
      {restoring && <RestoreMaintenanceInvoiceDialog invoice={v} onClose={() => setRestoring(false)} />}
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
