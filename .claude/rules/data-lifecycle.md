# Data lifecycle — rules kept in the repository

This file lives in the git repository so the rule below travels with the code. No `paths:` list: it loads for every
session whose project folder is `prototype/`. The same rule is in the root `CLAUDE.md` ("Database Export Completeness"),
next to "Database backup maintenance" (automatic table discovery); the root `.claude/rules/data-lifecycle.md` holds the
other data-lifecycle rules. Keep the copies equal.

## Database Export Completeness (mandatory — owner, 4 Dec 2026)

Applies to **all future ERP modules and features.** There are two complete exports in Settings → Data, with different
purposes:
- **Complete database backup (JSON)** — the technical backup and restore format: every application table, every column,
  every row, discovered automatically from PostgreSQL's catalogs (no table list: `src/lib/server/backup/system-backup.ts`,
  `APP_TABLE_WHERE`). See "Database backup maintenance" in the root `CLAUDE.md`.
- **Export Complete Database (CSV)** — the **business data export**: the ERP's records as its screens present them, one
  CSV per module list in a ZIP (`src/lib/backup/business-export.ts`), read through the ERP's own API with readable
  labels, names instead of ids and the screens' derived figures. It is NOT the raw tables and is not restorable.
Procedures: `docs/DATABASE_BACKUP_AND_RESTORE.md`.

Whenever a new feature, module, database table, column, field, relationship or persistent value is introduced or modified:
1. **Include every new ERP feature in the business CSV export** — a new module or list gets its own module CSV (in its
   module's folder), read through its `api.*.list()` and added to `loadBusinessData` / `buildBusinessTables`.
2. **Represent every new business field and value in the appropriate module CSV**, under the label the screen uses, with
   ids resolved to names and derived figures calculated by the same domain function the screen uses — never a second
   calculation, never a raw database column name.
3. **Handle new relationships and historical records correctly:** one-to-many data (lines, allocations, dated histories)
   gets its own related CSV so no total is repeated; archived, inactive, ended, historical and opening records are
   always included — never filtered by status or period.
4. **Never silently exclude a new table, column or value.** Anything deliberately left out of the business export
   (technical or system data) is named in `NOT_IN_BUSINESS_EXPORT` (and so in `_README.txt`).
5. **Add tests proving that the displayed business data and the exported CSV values agree** (`npm run
   check:business-export`): the screen's labels, one row per record, values and derived figures equal to what the ERP
   shows, related records resolved, no duplicated totals, archived / historical records present.
6. **The technical JSON backup must also continue to include every application table and column** (automatic discovery;
   `npm run check:system-backup` proves it).
7. **Before declaring a feature complete, verify that both the business CSV export and the JSON backup remain
   comprehensive.**
