# Data lifecycle — rules kept in the repository

This file lives in the git repository so the rule below travels with the code. No `paths:` list: it loads for every
session whose project folder is `prototype/`. The same rule is in the root `CLAUDE.md` ("Database Export Completeness"),
next to "Database backup maintenance" (automatic table discovery); the root `.claude/rules/data-lifecycle.md` holds the
other data-lifecycle rules. Keep the copies equal.

## Database Export Completeness (mandatory — owner, 4 Dec 2026)

Applies to **all future ERP modules and features.** The complete exports are Settings → Data → **Complete database backup (JSON)** and **Export Complete Database (CSV)** (one CSV per table in a ZIP with a manifest; `src/lib/backup/csv-export.ts`). Both discover their tables automatically from PostgreSQL's catalogs — no table list (`src/lib/server/backup/system-backup.ts`, `APP_TABLE_WHERE`) — and share the same verified rows (`fetchVerifiedTables`). Procedures: `docs/DATABASE_BACKUP_AND_RESTORE.md`.

Whenever a new feature, module, database table, column, field, relationship or persistent value is introduced or modified:
1. **Update the complete CSV export if necessary** (e.g. a value its cell conversion can't carry exactly).
2. **Ensure every new database value is exported.**
3. **Ensure the export includes all relevant records and historical data** (archived, inactive, ended, deleted-snapshot and audit rows — never a filter).
4. **Update the export manifest and tests where necessary.**
5. **Never silently exclude a new table, column or value.**
6. **Add automated tests proving that the new data appears in the export** (`npm run check:system-backup` compares every CSV cell and every JSON row with the database; extend it for anything it doesn't cover).
7. **Before declaring a feature complete, verify that both the JSON and CSV backup mechanisms remain comprehensive.**
