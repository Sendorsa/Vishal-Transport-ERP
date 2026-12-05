/**
 * Which `api.<ns>.<method>` calls only read. One list for the shared database's allowlist (server/erp/http.ts: reads
 * run without the write lock) and UI Preview Mode (client.ts: the UI's other calls are blocked while previewing — a
 * browser guard against accidental changes, not server-side enforcement).
 */
// importPlan / rollbackPlan: the Expense import's dry runs (Phase 2B) — reads, so the shared database never persists them.
const READS = new Set(["restorePlan", "localExpenseCounts", "list", "get", "page", "options", "listMonth", "listVehicle", "listTankerFills", "summary", "lastRates", "stationMonths", "dashboard", "figures", "history", "editedIds", "unreviewedDeletions", "checkRestore", "exportBackup", "businessData", "importPlan", "rollbackPlan"])

export const isReadMethod = (ns: string, method: string) => READS.has(method) || (ns === "settings" && method === "get")

/** Finance → EMI (owner, 5 Dec 2026): browser data only for now — the shared database's method list never runs these. */
export const isBrowserOnlyMethod = (name: string) => /^emi[A-Z]\w*\./.test(name)
