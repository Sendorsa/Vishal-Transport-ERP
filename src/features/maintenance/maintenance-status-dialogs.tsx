"use client"

import { useState } from "react"
import { toast } from "sonner"
import { Input } from "@/components/ui/input"
import { FormModal } from "@/components/shared/form-modal"
import { Field } from "@/components/shared/misc"
import { DeleteDialog } from "@/components/shared/row-actions"
import { monthLabel } from "@/domain/diesel"
import { statusReasonProblem, type MaintenanceView } from "@/domain/maintenance"
import { formatDate, formatINR } from "@/lib/format"
import { useMaintenanceActions } from "./maintenance-data"

/*
 * Archive, Restore and Permanent delete (owner, 2 Dec 2026) — three different things, kept visibly apart:
 *   Archive  (edit: Dev, Owner, Employee, EMP 1) — out of the register and every total; nothing is deleted; restorable.
 *   Restore  (edit) — back exactly as it was: the same items, amounts and attachments.
 *   Delete   (delete: the Owner and Dev only) — permanent, red, with its own confirmation; points to Archive instead.
 * Each needs a reason (at least 3 characters).
 */

const recordLine = (v: MaintenanceView) =>
  `${v.supplierName} · invoice ${v.invoiceNo} · ${v.regNo} · ${formatDate(v.date)} · ${v.items.length} item${v.items.length === 1 ? "" : "s"} · ${formatINR(v.totals.total)}`
const files = (n: number) => `${n} attachment${n === 1 ? "" : "s"}`

function StatusReasonDialog({
  invoice: v,
  mode,
  onDone,
  onClose,
}: {
  invoice: MaintenanceView
  mode: "archive" | "restore"
  onDone?: () => void
  onClose: () => void
}) {
  const act = useMaintenanceActions()
  const [reason, setReason] = useState("")
  const [touched, setTouched] = useState(false)
  const error = statusReasonProblem(reason, mode === "archive" ? "archiving" : "restoring")
  const archive = mode === "archive"
  return (
    <FormModal
      open
      onOpenChange={(o) => !o && onClose()}
      title={archive ? "Archive this invoice?" : "Restore this invoice?"}
      description={
        archive
          ? `It leaves the register, the Monthly Sheet and every Maintenance total. Nothing is deleted: its items, amounts${v.attachments.length ? ` and ${files(v.attachments.length)}` : ""} are kept, and it can be restored at any time from Archived.`
          : `It returns to the register and the ${monthLabel(v.date.slice(0, 7))} totals exactly as it was — the same items, amounts${v.attachments.length ? ` and ${files(v.attachments.length)}` : ""}.`
      }
      submitLabel={archive ? "Archive invoice" : "Restore invoice"}
      submitDisabled={!!error}
      onSubmit={() => {
        setTouched(true)
        if (error) return
        try {
          if (archive) act.archiveInvoice(v.id, reason)
          else act.restoreInvoice(v.id, reason)
          toast.success(archive ? `Invoice ${v.invoiceNo} archived — find it under Archived` : `Invoice ${v.invoiceNo} restored`)
          onDone?.()
          onClose()
        } catch (e) {
          toast.error(e instanceof Error ? e.message : String(e))
        }
      }}
    >
      <div className="rounded-lg border bg-muted/40 px-3 py-2 text-sm font-medium">{recordLine(v)}</div>
      {!archive && v.archiveReason && (
        <p className="text-xs text-muted-foreground">
          Archived{v.archivedAt ? ` on ${formatDate(v.archivedAt.slice(0, 10))}` : ""}: “{v.archiveReason}”
        </p>
      )}
      <Field label={archive ? "Reason for archiving" : "Reason for restoring"} required error={touched ? (error ?? undefined) : undefined} hint={`Required — kept with this ${archive ? "archive" : "restore"} in the audit log`}>
        <Input
          value={reason}
          onChange={(e) => {
            setReason(e.target.value)
            setTouched(true)
          }}
          onBlur={() => setTouched(true)}
          placeholder={archive ? "e.g. Entered twice — the same bill as BE-1162" : "e.g. Archived by mistake — the bill is genuine"}
          maxLength={200}
          aria-required="true"
          aria-invalid={touched && !!error}
          autoFocus
        />
      </Field>
    </FormModal>
  )
}

export const ArchiveMaintenanceInvoiceDialog = (p: { invoice: MaintenanceView; onDone?: () => void; onClose: () => void }) => <StatusReasonDialog {...p} mode="archive" />
export const RestoreMaintenanceInvoiceDialog = (p: { invoice: MaintenanceView; onDone?: () => void; onClose: () => void }) => <StatusReasonDialog {...p} mode="restore" />

/** Permanent deletion (the Owner and Dev only): names the invoice, says it can't be undone, needs a reason. */
export function DeleteMaintenanceInvoiceDialog({ invoice: v, onDeleted, onClose }: { invoice: MaintenanceView; onDeleted: () => void; onClose: () => void }) {
  const act = useMaintenanceActions()
  return (
    <DeleteDialog
      title="Permanently delete this invoice?"
      record={recordLine(v)}
      impact={`This can't be undone: the invoice, its items${v.attachments.length ? ` and its ${files(v.attachments.length)}` : ""} are removed for good${v.status === "ACTIVE" ? `, and the Maintenance totals for ${v.company} and ${v.regNo} change` : ""}. To take it out of the register but keep it, archive it instead. Prototype: removed from the demo data only.`}
      submitLabel="Delete permanently"
      onConfirm={async (reason) => {
        try {
          act.deleteInvoice(v.id, reason)
          toast.success("Invoice permanently deleted (prototype demo data)")
          onDeleted()
        } catch (e) {
          toast.error(e instanceof Error ? e.message : String(e))
        }
      }}
      onClose={onClose}
    />
  )
}
