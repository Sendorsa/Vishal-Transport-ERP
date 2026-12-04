import { beginAsUser } from "@/lib/server/erp/engine"
import { requestIdentity, serverTransact, toErpError } from "@/lib/server/erp/http"
import { can } from "@/lib/permissions"
import { createClient } from "@/lib/supabase/server"

/**
 * POST /api/erp/maintenance-files — Maintenance bill files' cleanup pass (owner, 4 Dec 2026), as the signed-in user (RLS
 * and the Storage rules apply; no service key). Any Maintenance role: unfinished uploads older than 24 h expire (and are
 * queued). The Owner / Dev (`maintenance:delete`): due queued files — a deleted bill's, a removed file's, an expired
 * upload's — are claimed, removed through the Storage API, and each confirmed gone before it is completed (otherwise
 * retried later with backoff). The app runs it after a deletion and when the Owner / Dev opens Maintenance.
 */
export async function POST() {
  const identity = await requestIdentity()
  if ("error" in identity) return Response.json({ error: { message: identity.error } }, { status: identity.status })
  if (!can(identity.role, "maintenance")) return Response.json({ error: { message: "Your role can't open Maintenance." } }, { status: 403 })
  try {
    const transact = serverTransact()
    const asUser = <T,>(fn: (sql: Parameters<Parameters<typeof transact>[0]>[0]) => Promise<T>) =>
      transact(async (sql) => {
        await beginAsUser(sql, identity)
        return fn(sql)
      })
    await asUser((sql) => sql(`select private.maintenance_expire_pending()`))
    if (!can(identity.role, "maintenance", "delete")) return Response.json({ removed: 0, pending: 0 })
    const claimed = await asUser((sql) => sql<{ id: number; storage_path: string }>(`select id, storage_path from private.maintenance_purge_claim(50)`))
    if (!claimed.length) return Response.json({ removed: 0, pending: 0 })
    const supabase = await createClient()
    const { error } = await supabase.storage.from("maintenance-bills").remove(claimed.map((c) => c.storage_path))
    const results = await asUser(async (sql) => {
      const out: string[] = []
      for (const c of claimed) out.push((await sql<{ r: string }>(`select private.maintenance_purge_finish($1, $2) as r`, [c.id, error ? error.message.slice(0, 500) : null]))[0].r)
      return out
    })
    return Response.json({ removed: results.filter((r) => r === "completed").length, pending: results.filter((r) => r !== "completed").length })
  } catch (e) {
    const { status, body, log } = toErpError(e)
    if (log) console.error("[erp] maintenance file cleanup failed:", e)
    return Response.json({ error: body }, { status })
  }
}
