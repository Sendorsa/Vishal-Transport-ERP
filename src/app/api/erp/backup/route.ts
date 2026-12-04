import { handleSystemBackup } from "@/lib/server/backup/system-backup"
import { beginAsUser } from "@/lib/server/erp/engine"
import { requestIdentity, serverTransact, toErpError } from "@/lib/server/erp/http"

/** A large table's pages and the manifest's checksums can take a while; each request stays one read-only transaction. */
export const maxDuration = 60

/**
 * GET /api/erp/backup?part=manifest | ?part=page&table=…&after=… — Settings → Data → Complete database backup.
 * Dev only, checked on the server from the verified account (never the browser's word); read-only; RLS on (the caller's
 * own role, no service key). See src/lib/server/backup/system-backup.ts.
 */
export async function GET(request: Request) {
  const identity = await requestIdentity()
  if ("error" in identity) return Response.json({ error: { message: identity.error } }, { status: identity.status })
  try {
    const { status, body } = await handleSystemBackup(serverTransact(), identity, new URL(request.url).searchParams, beginAsUser)
    if (status === 403) console.warn(`[erp-denied] ${JSON.stringify({ role: identity.role, profileId: identity.profileId, method: "system-backup", reason: "not Dev" })}`)
    return new Response(body, { status, headers: { "content-type": "application/json", "cache-control": "no-store" } })
  } catch (e) {
    const { status, body, log } = toErpError(e)
    // A backup that can't prove it is complete says why (row-count check missing, rows hidden, no primary key).
    const message = e instanceof Error && /backup/i.test(e.message) ? e.message : body.message
    if (log) console.error("[erp] system backup failed:", e)
    return Response.json({ error: { ...body, message } }, { status: status === 500 && message !== body.message ? 409 : status })
  }
}
