"use client"

import { useMemo, useState, useSyncExternalStore } from "react"
import Link from "next/link"
import { Bell, BellOff, BellRing, CheckCheck, CircleCheck } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmptyState, NoAccess, PageSkeleton } from "@/components/shared/misc"
import { PageHeader } from "@/components/shared/page-header"
import { formatAuditTime } from "@/domain/audit"
import { EMI_STATUS_LABEL } from "@/domain/emi"
import { isSharedBackend } from "@/lib/api/client"
import { useEmiMarkRead, useEmiNotifications } from "@/lib/api/hooks"
import { useCan } from "@/lib/app-state"
import { formatDate, formatINR } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { EmiNotification } from "@/lib/types"
import { useEmiAutoProcess } from "./emi-data"

/** Unread EMI notifications (0 for roles without EMI — nothing is loaded for them). */
export function useEmiUnread() {
  const list = useEmiNotifications().data
  return useMemo(() => (list ?? []).filter((n) => !n.readAt).length, [list])
}

const newestFirst = (a: EmiNotification, b: EmiNotification) => b.createdAt.localeCompare(a.createdAt) || b.dueDate.localeCompare(a.dueDate) || b.id.localeCompare(a.id)

/** The browser's notification permission, live (it changes only when the person answers the browser's prompt). */
function usePermission() {
  return useSyncExternalStore(
    (cb) => {
      const t = setInterval(cb, 2000)
      return () => clearInterval(t)
    },
    () => (typeof Notification === "undefined" ? "unsupported" : Notification.permission),
    () => "unsupported"
  )
}

/**
 * Finance → EMI Notifications (owner, 5 Dec 2026): one notification per processed EMI, newest first, unread / read.
 * Reading never deletes one. Opening the page processes anything due (and marks nothing read).
 */
export function EmiNotifications() {
  const can = useCan()
  const q = useEmiNotifications()
  const markRead = useEmiMarkRead()
  const [show, setShow] = useState<"ALL" | "UNREAD">("ALL")
  const permission = usePermission()
  useEmiAutoProcess(true)
  const all = useMemo(() => [...(q.data ?? [])].sort(newestFirst), [q.data])
  const unread = all.filter((n) => !n.readAt)
  if (!can("emi")) return <NoAccess what="EMI Notifications" />
  if (isSharedBackend) return <EmptyState icon={BellRing} title="EMI is kept on this computer only for now" description="EMI runs on the local ERP (localhost) in this first version — it isn't on the shared database yet." />
  if (!q.data) return <PageSkeleton />
  const list = show === "UNREAD" ? unread : all
  const read = async (ids: string[]) => {
    const n = await markRead.mutateAsync(ids)
    if (ids.length > 1) toast.success(`${n} notification${n === 1 ? "" : "s"} marked as read`)
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="EMI Notifications"
        meta={unread.length ? <Badge className="bg-red-600 text-white">{unread.length} unread</Badge> : <Badge variant="secondary">All read</Badge>}
        description="One notification for every EMI the ERP deducts, newest first. Reading one keeps it here."
        actions={
          <>
            {permission === "default" && (
              <Button variant="outline" onClick={() => void Notification.requestPermission()} title="Your browser asks once; you can change it later in the browser's site settings">
                <Bell /> Enable browser notifications
              </Button>
            )}
            {unread.length > 0 && (
              <Button onClick={() => void read(unread.map((n) => n.id))} disabled={markRead.isPending}>
                <CheckCheck /> Mark all {unread.length} as read
              </Button>
            )}
          </>
        }
      />
      <p className="text-xs text-muted-foreground">
        {permission === "granted"
          ? "Browser notifications are on: you're also notified while this ERP is open in a tab. "
          : permission === "denied"
            ? "Browser notifications are blocked for this site — this page still lists every EMI. "
            : ""}
        EMIs are deducted automatically when the ERP is open (on start, when you come back to it, and at midnight); anything due while it was closed is
        deducted the next time it opens.
      </p>

      <div className="inline-flex rounded-lg border p-0.5 text-sm" role="tablist" aria-label="Show">
        {(["ALL", "UNREAD"] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={show === k} onClick={() => setShow(k)} className={cn("rounded-md px-3 py-1", show === k ? "bg-muted font-medium" : "text-muted-foreground")}>
            {k === "ALL" ? `All (${all.length})` : `Unread (${unread.length})`}
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <EmptyState icon={show === "UNREAD" ? CircleCheck : BellOff} title={show === "UNREAD" ? "No unread EMI notifications" : "No EMI deductions yet"} description={show === "UNREAD" ? undefined : "A notification appears here every time an EMI is deducted."} />
      ) : (
        <ul className="space-y-2">
          {list.map((n) => (
            <NotificationCard key={n.id} n={n} onRead={() => void read([n.id])} busy={markRead.isPending} />
          ))}
        </ul>
      )}
    </div>
  )
}

export function NotificationCard({ n, onRead, busy, hideLoanLink }: { n: EmiNotification; onRead?: () => void; busy?: boolean; hideLoanLink?: boolean }) {
  const done = n.status === "COMPLETED"
  return (
    <li className={cn("rounded-xl border bg-card p-3 text-sm sm:p-4", !n.readAt && "border-red-200 bg-red-50/40 dark:border-red-900/50 dark:bg-red-950/10")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">
            {!n.readAt && <span className="mr-1.5 inline-block size-2 rounded-full bg-red-600 align-middle" aria-label="Unread" />}
            EMI deduction processed for loan <span className="num">{n.loanAccountNo}</span>.
          </p>
          <p className="text-xs text-muted-foreground">
            {n.vehicle || "—"} · {n.company || "—"} · deducted {formatDate(n.dueDate)} · {formatAuditTime(n.createdAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {done && <Badge className="bg-emerald-600 text-white">Completed</Badge>}
          {n.readAt ? <span className="text-xs text-muted-foreground">Read</span> : onRead && (
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onRead} disabled={busy}>
              <CheckCheck className="size-3" /> Mark as read
            </Button>
          )}
        </div>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3 lg:grid-cols-6">
        <Item label="Scheduled EMI" value={formatINR(n.scheduledAmount)} />
        <Item label="Actual deduction" value={formatINR(n.amount)} strong />
        <Item label="Previous balance" value={formatINR(n.balanceBefore)} />
        <Item label="Remaining balance" value={formatINR(n.balanceAfter)} strong />
        <Item label="EMI count" value={`${n.emisBefore} → ${n.emisAfter}`} />
        <Item label="Status" value={EMI_STATUS_LABEL[n.status]} />
      </dl>
      {!hideLoanLink && (
        <Link href={`/emi/${n.loanId}`} className="mt-2 inline-block text-xs font-medium hover:underline">
          Open the loan →
        </Link>
      )}
    </li>
  )
}

function Item({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("num", strong && "font-medium")}>{value}</dd>
    </div>
  )
}
