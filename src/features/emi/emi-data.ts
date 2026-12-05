"use client"

import { useEffect, useMemo, useRef } from "react"
import { emiViews } from "@/domain/emi"
import { useEmiAdjustments, useEmiDeductions, useEmiEnabled, useEmiLoans, useEmiNotifications, useEmiProcess } from "@/lib/api/hooks"
import { useCan, usePreviewRole, useToday } from "@/lib/app-state"
import { formatINR } from "@/lib/format"
import type { EmiNotification } from "@/lib/types"

/** Every EMI list and the loans' views (state worked out from terms + deductions + adjustments). */
export function useEmiData() {
  const loans = useEmiLoans()
  const deductions = useEmiDeductions()
  const adjustments = useEmiAdjustments()
  const notifications = useEmiNotifications()
  const views = useMemo(() => (loans.data && deductions.data && adjustments.data ? emiViews(loans.data, deductions.data, adjustments.data) : []), [loans.data, deductions.data, adjustments.data])
  return {
    ready: !!(loans.data && deductions.data && adjustments.data && notifications.data),
    error: loans.error ?? deductions.error ?? adjustments.error ?? notifications.error,
    views,
    notifications: notifications.data ?? [],
  }
}

/**
 * Browser notifications for EMIs this tab just processed — only when the person allowed them (asked once, from the EMI
 * Notifications page, never automatically). A `tag` per deduction: the same EMI is never announced twice.
 */
export function announce(created: EmiNotification[]) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted" || !created.length) return
  try {
    if (created.length > 3) {
      new Notification(`${created.length} EMI deductions processed`, { body: "Open Finance → EMI Notifications to see each loan.", tag: `vt-emi-${created[0].id}` })
      return
    }
    for (const n of created)
      new Notification(`EMI deduction processed for loan ${n.loanAccountNo}`, {
        body: `${formatINR(n.amount)} deducted · balance ${formatINR(n.balanceBefore)} → ${formatINR(n.balanceAfter)} · EMIs ${n.emisBefore} → ${n.emisAfter}${n.status === "COMPLETED" ? " · loan completed" : ""}`,
        tag: `vt-emi-${n.deductionId}`,
      })
  } catch {
    // a browser that refuses page notifications (e.g. some mobile browsers): the in-app page still has them
  }
}

/**
 * Automatic EMI processing while this browser has the ERP open (owner, 5 Dec 2026): when the ERP starts, when the tab
 * becomes visible or focused again, at India midnight (useToday re-renders), every 15 minutes while visible, and when
 * an EMI page opens (`onOpen`). Dev only (the `emi` permission); not in UI Preview Mode (it would be a write). Safe to run any
 * number of times and in several tabs at once — the API never processes a due date twice. Nothing runs while the
 * browser or the local server is closed: overdue EMIs are processed the next time the ERP opens.
 */
export function useEmiAutoProcess(onOpen = false) {
  const on = useEmiEnabled()
  const can = useCan()
  const preview = usePreviewRole()
  const today = useToday()
  const process = useEmiProcess()
  const ref = useRef(process)
  useEffect(() => {
    ref.current = process
  })
  const allowed = on && can("emi", "edit") && !preview
  useEffect(() => {
    if (!allowed) return
    let live = true
    const run = () => {
      if (document.visibilityState !== "visible") return
      void ref.current().then((created) => live && announce(created), () => undefined) // retried at the next trigger
    }
    run()
    if (onOpen) return () => void (live = false) // a page's own run: the shell keeps the listeners
    document.addEventListener("visibilitychange", run)
    window.addEventListener("focus", run)
    const timer = setInterval(run, 15 * 60_000)
    return () => {
      live = false
      document.removeEventListener("visibilitychange", run)
      window.removeEventListener("focus", run)
      clearInterval(timer)
    }
  }, [allowed, today, onOpen])
}

/** Mounted once in the app shell. */
export function EmiAutoProcess() {
  useEmiAutoProcess()
  return null
}
