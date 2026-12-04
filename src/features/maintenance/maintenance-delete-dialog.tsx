"use client"

import { toast } from "sonner"
import { DeleteDialog } from "@/components/shared/row-actions"
import { type MaintenanceView } from "@/domain/maintenance"
import { useDeleteMaintenanceInvoice } from "@/lib/api/hooks"
import { formatDate, formatINR } from "@/lib/format"

/**
 * Deleting a maintenance bill (the Owner and Dev only — owner, 4 Dec 2026; bills are never archived): names the bill,
 * says it can't be undone and what goes with it, needs a reason (kept on the DELETED audit event with the whole bill).
 */
export function DeleteMaintenanceInvoiceDialog({ invoice: v, onDeleted, onClose }: { invoice: MaintenanceView; onDeleted: () => void; onClose: () => void }) {
  const del = useDeleteMaintenanceInvoice()
  const files = v.attachments.length
  return (
    <DeleteDialog
      title="Delete this bill?"
      record={`${v.supplierName} · invoice ${v.invoiceNo} · ${v.regNo} · ${formatDate(v.date)} · ${v.items.length} item${v.items.length === 1 ? "" : "s"} · ${formatINR(v.totals.total)}`}
      impact={`This can't be undone: the bill, its items${files ? ` and its ${files} attached file${files === 1 ? "" : "s"}` : ""} are deleted, and the Maintenance totals for ${v.company} and ${v.regNo} change. The audit log keeps the deleted bill, who deleted it, when and why.`}
      submitLabel="Delete bill"
      pending={del.isPending}
      onConfirm={async (reason) => {
        try {
          await del.mutateAsync({ id: v.id, reason, version: v.updatedAt })
          toast.success(`Bill ${v.invoiceNo} deleted`)
          onDeleted()
        } catch {
          // the hook shows the error
        }
      }}
      onClose={onClose}
    />
  )
}
