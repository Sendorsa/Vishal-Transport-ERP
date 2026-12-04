/**
 * Restore a complete system backup (`vishal-erp-system-backup`: Settings → Data → Complete database backup, or
 * supabase/scripts/02-backup-business-data.sql) into a LOCAL, disposable database built from supabase/migrations:
 *
 *   npm run backup:restore -- --file <backup.json> --database-url postgres://postgres:postgres@127.0.0.1:54322/postgres [--dry-run] [--confirm REPLACE-ALL-APPLICATION-DATA]
 *
 * Prints the pre-restore report first. Without --confirm it only checks (nothing is changed). --dry-run restores inside a
 * transaction, verifies counts, checksums and foreign keys, then rolls back. Refuses any database that isn't local: an
 * explicit local host in the URL (no PGHOST fallback, no host override), a server that sees the connection on its
 * loopback (or is a local Docker / Podman container behind a mapped port), and a superuser (Supabase's hosted postgres
 * is not). A localhost SSH tunnel to another server's own localhost can't
 * be told apart — never run it with such a tunnel open. See docs/DATABASE_BACKUP_AND_RESTORE.md.
 */
import { readFileSync } from "node:fs"
import postgres from "postgres"
import { assertLocalDatabase, assertLocalServer, checkRestore, isDryRunRollback, restoreSystemBackup, RESTORE_CONFIRMATION, type RestoreReport } from "../src/lib/server/backup/restore-system-backup"

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
function print(report: RestoreReport) {
  console.log(`\nPre-restore report: ${report.ok ? "OK" : "REFUSED"}`)
  for (const t of report.tables) console.log(`  ${t.table.padEnd(40)} backup ${String(t.backupRows).padStart(8)}   target now ${t.targetRowsNow ?? "missing"}`)
  for (const w of report.warnings) console.log(`  warning: ${w}`)
  for (const e of report.errors) console.log(`  ERROR: ${e}`)
}

async function main() {
  const file = arg("file")
  const url = arg("database-url")
  if (!file || !url) throw new Error("Usage: --file <backup.json> --database-url <local postgres URL> [--dry-run] [--confirm " + RESTORE_CONFIRMATION + "]")
  // Connect ONLY with what was validated (never the raw URL, never PGHOST): see assertLocalDatabase.
  const target = assertLocalDatabase(url)
  const text = readFileSync(file, "utf8")
  const db = postgres({ ...target, max: 1, onnotice: () => undefined })
  const sql = ((t: string, p?: unknown[]) => db.unsafe(t, (p ?? []) as never[])) as never
  try {
    await assertLocalServer(sql) // the server's own view: loopback, a Unix socket, or a local Docker / Podman container
    const { report } = await checkRestore(sql, text)
    print(report)
    if (!report.ok) process.exitCode = 1
    const confirm = arg("confirm")
    const dryRun = process.argv.includes("--dry-run")
    if (!report.ok || (!confirm && !dryRun)) return console.log(report.ok ? `\nChecked only. To restore: --confirm ${RESTORE_CONFIRMATION} (or --dry-run).` : "")
    try {
      const done = await db.begin((tx) => restoreSystemBackup(((t: string, p?: unknown[]) => tx.unsafe(t, (p ?? []) as never[])) as never, text, { confirm: dryRun ? RESTORE_CONFIRMATION : confirm!, dryRun }))
      console.log(`\nRestored ${done.restored?.rows} rows in ${done.restored?.tables} tables; counts, checksums and foreign keys verified.`)
    } catch (e) {
      if (isDryRunRollback(e)) console.log(`\nDry run OK: ${e.report.restored?.rows} rows in ${e.report.restored?.tables} tables would be restored; counts, checksums and foreign keys verified; rolled back.`)
      else throw e
    }
  } finally {
    await db.end()
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
