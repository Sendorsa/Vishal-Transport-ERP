"use client"

import { useEffect, useRef, useState } from "react"
import { isServer, MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { toast } from "sonner"
import { ConflictError } from "@/lib/versions"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Toaster } from "@/components/ui/sonner"
import { subscribeExternal } from "@/lib/storage/local-store"
import { isSharedBackend } from "@/lib/api/client"
import { keysForModules } from "@/lib/api/hooks"
import { subscribePreview } from "@/lib/identity"
import { usePreviewRole } from "@/lib/app-state"

function makeQueryClient() {
  const client: QueryClient = new QueryClient({
    // A stale edit was refused (someone else saved first): load their version in the background. The open dialog keeps
    // what the user typed, so they can re-apply it on top of the newer record.
    mutationCache: new MutationCache({ onError: (e) => void (e instanceof ConflictError && client.invalidateQueries()) }),
    // Shared database: a read that fails (offline, session ended, server error) is said out loud — never an empty
    // page that looks like "no data". One toast per message (sonner id), not one per query.
    queryCache: new QueryCache({ onError: (e) => void (isSharedBackend && toast.error(e instanceof Error ? e.message : "Couldn't load data from the server.", { id: e instanceof Error ? e.message : "load-error" })) }),
    defaultOptions: {
      queries: {
        // Shared database: loaded data stays fresh for 5 minutes, because the change feed (SharedSync, every 20 s and
        // at once when the tab becomes visible) invalidates whatever another session — or this one — changed. Saves
        // here also invalidate their own keys at once. The 5 minutes only bound what the feed can't report (another
        // session's deletion review; a Dev changing this account's customer access).
        staleTime: isSharedBackend ? 5 * 60_000 : 60_000,
        // Coming back to the tab refetches only data older than staleTime; anything changed meanwhile is already
        // invalidated by the feed's visibility poll.
        refetchOnWindowFocus: isSharedBackend,
        retry: 1,
      },
    },
  })
  return client
}

let browserQueryClient: QueryClient | undefined

function getQueryClient() {
  if (isServer) return makeQueryClient()
  if (!browserQueryClient) browserQueryClient = makeQueryClient()
  return browserQueryClient
}

/** Keeps other open tabs in sync when data changes in this one. */
function StorageSync({ client }: { client: QueryClient }) {
  useEffect(
    () =>
      subscribeExternal((name) => {
        if (name === "meta") client.invalidateQueries()
        else client.invalidateQueries({ queryKey: [name] })
      }),
    [client]
  )
  return null
}

/**
 * UI Preview Mode: starting, switching or ending a preview drops every cached query at once (so an AdBlue profile
 * preview never shows DEV's data from the cache, and Return to Dev shows DEV's again), and refetches the ones on screen
 * only after React has re-rendered for the new role (8 Dec 2026). Refetching straight away (resetQueries) re-ran DEV's
 * queries still on screen — the sidebar's mileage-alert and EMI badges, a page the profile can't open — as that
 * profile, so its off-list reads failed with "UI Preview Mode: Adblue can't load this" on pages Adblue may open.
 */
function PreviewReset({ client }: { client: QueryClient }) {
  const preview = usePreviewRole()
  const shown = useRef(preview)
  useEffect(() => subscribePreview(() => client.getQueryCache().findAll().forEach((q) => q.reset())), [client])
  useEffect(() => {
    if (shown.current === preview) return
    shown.current = preview
    void client.refetchQueries({ type: "active" })
  }, [client, preview])
  return null
}

/** How often other people's changes are picked up on the shared database (owner's decision OD-5: 20 seconds). */
export const SYNC_INTERVAL_MS = 20_000

/**
 * Shared database: every 20 seconds while the tab is visible (and at once when it becomes visible again), asks the
 * server which modules changed since the last look — as this role may see them — and refreshes only those queries.
 * No page reload; forms keep their own state, so unsaved input is never overwritten. Offline: it just tries again.
 */
function SharedSync({ client }: { client: QueryClient }) {
  useEffect(() => {
    let cursor: string | null = null
    let busy = false
    const poll = async () => {
      if (busy || document.visibilityState !== "visible") return
      busy = true
      try {
        const res = await fetch(`/api/erp/changes${cursor ? `?since=${encodeURIComponent(cursor)}` : ""}`, { cache: "no-store", credentials: "same-origin" })
        if (res.ok && (res.headers.get("content-type") ?? "").includes("application/json")) {
          const body = (await res.json()) as { cursor: string; modules: string[] }
          if (cursor && body.modules.length) await Promise.all(keysForModules(body.modules).map((k) => client.invalidateQueries({ queryKey: [k] })))
          cursor = body.cursor
        }
      } catch {
        // offline or the server is unreachable: nothing to refresh; the next tick tries again
      } finally {
        busy = false
      }
    }
    void poll()
    const timer = setInterval(poll, SYNC_INTERVAL_MS)
    const onVisible = () => void poll()
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("online", onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("online", onVisible)
    }
  }, [client])
  return null
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(getQueryClient)
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={200}>
        {isSharedBackend ? <SharedSync client={client} /> : <StorageSync client={client} />}
        {children}
        {/* After the page: its effects run last, once every query on screen has the previewed role's options. */}
        <PreviewReset client={client} />
        <Toaster position="bottom-right" richColors closeButton mobileOffset={{ bottom: "calc(8.5rem + env(safe-area-inset-bottom))" }} /> {/* phones: above the tab bar and a form's fixed Save bar */}
      </TooltipProvider>
    </QueryClientProvider>
  )
}
