"use client"

import { useMemo } from "react"
import Link from "next/link"
import { ArrowDown, ArrowUp, CheckCheck } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { customerSlug, UNALLOCATED } from "@/domain/diesel"
import { alertBadge, BASIS_LABEL, deviationOf, directionOf, inAlertScope, isOpenAlert, isReadAlert, type AlertScope } from "@/domain/mileage-alerts"
import { useCustomers, useMileageAlerts, useReviewMileageAlerts, useVehicles } from "@/lib/api/hooks"
import { formatAuditTime } from "@/domain/audit"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { Customer, MileageAlert, Vehicle } from "@/lib/types"
import { dieselHref } from "./parts"

/**
 * Diesel → mileage alerts (owner, 4 / 5 Dec 2026): in the sidebar and phone tab (every customer), on the Diesel title,
 * each customer card and beside each vehicle. Three states (alertBadge): unread → a red count; read but unresolved → a
 * small red dot, no count; resolved (cleared) → nothing. The list behind them has the unread alerts ("Mark as read")
 * and a "Marked as Read" section. Opening it changes nothing. Shown only to the roles that add or edit Diesel
 * (useMileageAlerts loads nothing for anyone else).
 */

export type { AlertScope }

/** What a scope's indicator shows: { unread, read, show: "COUNT" | "DOT" | null }. */
export function useMileageAlertBadge(scope: AlertScope = {}) {
  const alerts = useMileageAlerts().data
  const { customerId, vehicleId } = scope
  return useMemo(() => alertBadge(alerts ?? [], { customerId, vehicleId }), [alerts, customerId, vehicleId])
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
/** The indicator's accessible name. */
export const alertBadgeLabel = (b: { unread: number; read: number }) =>
  b.unread ? `${plural(b.unread, "unread mileage alert")}` : `${plural(b.read, "mileage alert")} marked as read, not yet resolved`

/** The red count (unread), else the red dot (read, unresolved), else nothing; a click opens the alerts of its scope. */
export function MileageAlertsBadge({ scope = {}, className }: { scope?: AlertScope; className?: string }) {
  const alerts = useMileageAlerts().data
  const vehicles = useVehicles().data
  const customers = useCustomers().data
  const review = useReviewMileageAlerts()
  const { customerId, vehicleId } = scope
  const { unread, read } = useMemo(() => {
    const mine = (alerts ?? []).filter((a) => inAlertScope(a, { customerId, vehicleId })).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    return { unread: mine.filter(isOpenAlert), read: mine.filter(isReadAlert) }
  }, [alerts, customerId, vehicleId])
  if (!unread.length && !read.length) return null
  const vehicle = new Map((vehicles ?? []).map((v) => [v.id, v]))
  const customer = new Map((customers ?? []).map((c) => [c.id, c]))
  const label = alertBadgeLabel({ unread: unread.length, read: read.length })
  const markRead = async (ids: string[]) => {
    const done = await review.mutateAsync(ids)
    toast.success(`${plural(done, "mileage alert")} marked as read`)
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        {unread.length ? (
          <button
            type="button"
            onClick={(e) => e.stopPropagation()}
            className={cn("relative z-10 inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-red-600 px-1 text-xs font-medium text-white tabular-nums", className)}
            aria-label={label}
            title={label}
          >
            {unread.length}
          </button>
        ) : (
          <button type="button" onClick={(e) => e.stopPropagation()} className={cn("relative z-10 inline-flex size-5 items-center justify-center", className)} aria-label={label} title={label}>
            <span className="size-2.5 rounded-full bg-red-600" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96 max-w-[calc(100vw-2rem)]" onClick={(e) => e.stopPropagation()}>
        <div className="max-h-[28rem] space-y-3 overflow-y-auto">
          {unread.length > 0 && (
            <section>
              <p className="font-medium">{plural(unread.length, "unread mileage alert")}</p>
              <p className="text-xs text-muted-foreground">Fills whose mileage is 1.5 km/L or more above or below the vehicle&apos;s expected mileage. Marking one as read keeps it under Marked as Read until the fill is corrected.</p>
              <ul className="mt-1 divide-y">
                {unread.map((a) => (
                  <AlertRow key={a.id} a={a} vehicle={vehicle} customer={customer}>
                    <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={review.isPending} onClick={() => void markRead([a.id])}>
                      <CheckCheck className="size-3" /> Mark as read
                    </Button>
                  </AlertRow>
                ))}
              </ul>
              {unread.length > 1 && (
                <div className="flex justify-end pt-1">
                  <Button size="sm" disabled={review.isPending} onClick={() => void markRead(unread.map((a) => a.id))}>
                    <CheckCheck /> Mark all {unread.length} as read
                  </Button>
                </div>
              )}
            </section>
          )}
          {read.length > 0 && (
            <section className={cn(unread.length > 0 && "border-t pt-2")}>
              <p className="font-medium">Marked as Read · {read.length}</p>
              <p className="text-xs text-muted-foreground">Read but not resolved: they clear when the fill is edited back within ±1.5 km/L or deleted.</p>
              <ul className="mt-1 divide-y">
                {read.map((a) => (
                  <AlertRow key={a.id} a={a} vehicle={vehicle} customer={customer}>
                    <span className="text-xs text-muted-foreground">
                      Read {a.reviewedAt ? formatAuditTime(a.reviewedAt) : ""}
                      {a.reviewedBy ? ` by ${a.reviewedBy}` : ""}
                    </span>
                  </AlertRow>
                ))}
              </ul>
            </section>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** One alert: vehicle · customer · date, higher / lower, recorded vs expected and the deviation, a link to the entry. */
function AlertRow({ a, vehicle, customer, children }: { a: MileageAlert; vehicle: Map<string, Vehicle>; customer: Map<string, Customer>; children: React.ReactNode }) {
  const v = vehicle.get(a.vehicleId)
  const c = a.customerId ? customer.get(a.customerId) : undefined
  const dev = deviationOf(a)
  const higher = directionOf(a) === "HIGHER"
  const href = v ? dieselHref(c ? customerSlug(c) : UNALLOCATED, a.date.slice(0, 7), v.regNo) : null
  return (
    <li className="space-y-1 py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">
          {v?.regNo ?? "Unknown vehicle"} <span className="font-normal text-muted-foreground">· {c?.shortName || c?.name || "Unallocated"} · {formatDate(a.date)}</span>
        </span>
        <span className={cn("inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 text-xs font-medium", higher ? "bg-amber-500/10 text-amber-700 dark:text-amber-400" : "bg-red-500/10 text-red-700 dark:text-red-400")}>
          {higher ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />} {higher ? "Higher" : "Lower"} than expected
        </span>
      </div>
      <div className="text-xs text-muted-foreground">
        Recorded <span className="num font-medium text-foreground">{formatNumber(a.recordedKmpl, 2)} km/L</span> · expected{" "}
        <span className="num font-medium text-foreground">{formatNumber(a.expectedKmpl, 2)} km/L</span> ({BASIS_LABEL[a.basis]}) · deviation{" "}
        <span className="num font-medium text-foreground">
          {dev > 0 ? "+" : "−"}
          {formatNumber(Math.abs(dev), 2)} km/L
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {href && (
          <Link href={href} className="text-xs hover:underline">
            Open the entry
          </Link>
        )}
        {children}
      </div>
    </li>
  )
}
