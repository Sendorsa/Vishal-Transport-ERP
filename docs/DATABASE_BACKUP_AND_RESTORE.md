# Database backup and restore

*(3 Dec 2026; automatic discovery 4 Dec 2026. Format `vishal-erp-system-backup`, version 2 — the restore also reads 1.)*

A complete recovery of the Production database needs **five parts**. The JSON backup is the first; the others are
separate on purpose (secrets, cluster roles and binary files never go into the JSON). Each part says whether its
procedure was **verified locally** (on disposable PGlite / PostgreSQL 18.6 databases) or is **not verified against
Supabase** yet.

| Part | What | How | Verified |
|---|---|---|---|
| 1. Application data | Every table of every application schema — discovered, every column, every row | **Settings → Data → Complete database backup (JSON)** (Dev), or `supabase/scripts/02-backup-business-data.sql` | Locally, end to end (incl. the real route and browser download, 3 Dec) |
| 2. Schema objects | Functions, triggers, constraints, indexes, enums, RLS policies, grants | `supabase db dump` (schema) — or the repository's `supabase/migrations` | Locally with `pg_dump --schema-only` 18.6 (4 Dec) |
| 3. Roles | Cluster roles (`erp_server`, `authenticated`…) | `supabase db dump --role-only` | Locally with `pg_dumpall --roles-only` 18.6 |
| 4. Supabase Auth | `auth.users`, `auth.identities` (sign-in links; sessions and tokens — **secret**) | `supabase db dump --data-only --schema auth` | Mechanism locally (stand-in auth tables); **not against Supabase's real auth schema** |
| 5. Storage files | The bytes of uploaded files | Supabase CLI storage copy / Dashboard download | **Not verified** (no local Storage API); the JSON lists every object to check against |

## What the JSON backup holds — discovered, never listed

Tables are **discovered from PostgreSQL's catalogs**, not listed anywhere. The rule (`APP_TABLE_WHERE` in
`src/lib/server/backup/system-backup.ts`, repeated in `02` and in migration `20261203000000`'s count function):

- every ordinary or partitioned table (a partition's rows are read once, through its parent)
- in every schema **except** PostgreSQL's (`pg_*`, `information_schema`) and the Supabase platform's (`PLATFORM_SCHEMAS`:
  auth, storage, realtime, vault, extensions, graphql, cron, net, supabase_functions, supabase_migrations…)
- **except** tables created by a PostgreSQL extension (e.g. PostGIS's `spatial_ref_sys`).

So a **new module, schema, table or column is included with no code change**: every row (archived and historical
included — no filter), every column, empty tables, and tables **without a primary key** (ordered and checksummed by
their full content; identical duplicate rows kept). Every skipped schema that holds tables is **named** in the file
(`skipped_schemas`), never dropped silently. `check:system-backup` proves it by creating a brand-new schema, tables and a
column on a disposable database and exporting / restoring them with the backup code untouched.

What a Production database's discovery finds — before relying on the backup, and after adding a schema or extension:
`supabase/scripts/production-readonly/38-backup-discovery-preflight.sql` (read-only): every schema with tables, EXPORTED
or SKIPPED (check both columns make sense), tables without a primary key, and tables Dev can't read (`dev_unreadable` —
the Settings export would stop on them; `02` still has them).

The file: `format`, `format_version` (2), `source`, `exported_at`, `schema_version` (fingerprint of the tables and
columns), `schemas`, `skipped_schemas`, `row_counts`, `checksums` (md5 of each table's rows in key order), `coverage`
(every table: its schema, rows, columns — name, type, not null, generated, identity — and primary key; a note on a table
without one), `storage` (bucket and object list; `contents_included: false`), `excluded`, `tables`.

### Settings → Data → Complete database backup (JSON)

Dev only (checked on the server, `/api/erp/backup`). It reads the database as the signed-in Dev under row level security
(no bypass, no service key), page by page, and downloads `vishal-erp-complete-backup-<time>.json` only after:
- every table's rows were counted past RLS by `private.backup_row_counts()` (migration
  `20261203000000_backup_verification.sql` — **must be applied** first, otherwise the button refuses) and equal the rows
  exported — so no row is hidden; the function discovers the tables by the same rule, and a difference stops the export;
- every table could be read — a table Dev can't read (e.g. a new table whose migration gave Dev no access) **stops the
  export by name**;
- every table's received rows = its manifest count **and its manifest checksum**, recomputed in the browser with the
  manifest's own algorithm — so the file is exactly the database as of the manifest (one REPEATABLE READ snapshot);
- the file parses as valid JSON with exactly the declared tables.
Each request (the manifest, each page) is its own read-only REPEATABLE READ transaction: the requests do **not** share one
snapshot. A write after its table was exported is simply not in the file; a write to a table while it's being exported
fails that table's checksum and the export stops ("export again"). Otherwise it says why and saves **nothing**. Pages of
≤ 2,000 rows / ~1.5 MB (a table without a primary key pages by position).

### Settings → Data → Export Complete Database (CSV) — the business data export

Dev only, next to the JSON button (owner, 4 Dec 2026). **Not the database's tables:** the ERP's business data as its
screens present it, one CSV per module list, in one ZIP (`vishal-erp-business-data-<time>.zip`, built in the browser by
`src/lib/backup/business-export.ts`). It reads every list through the ERP's own API (`api.*.list()`), so it is exactly
what the signed-in role may see, as the screens get it: each fill's / AdBlue entry's customer from the vehicle's
assignment on its date, tanker fills saved without a rate at the tanker's average cost, AdBlue stock draws at FIFO cost.

- **Folders:** `operations/` (customers, route rates, vehicles, assignment / driver / company / status histories, resolved
  document alerts, drivers, trips), `fuel/` (diesel entries, fuel stations and their monthly ledger, tankers and their
  monthly ledger, loads, outside dispenses, transfers & adjustments, industrial supply and its tankers), `adblue/`
  (entries, purchases, vendors' accounts, payments and allocations), `vehicle-service/` (tyre invoices, invoice lines,
  payments, allocations, masters; Maintenance bills, bill items, bill files and lists), `expense/` (Road Tax, Insurance, Fitness, Fines, broker bills, payments, allocations,
  accounts), `finance/` (invoices, invoice lines, payments, receipt allocations), `settings/` (companies, vehicle types,
  payment categories, tax settings, month locks); `_contents.csv` lists every file, its module and row count;
  `_README.txt` the conventions and what isn't included.
- **Columns** are the screens' labels (Vehicle Number, Deployed at, KM since last fill, Closing Balance…); ids are
  resolved to names; derived figures come from the same domain functions as the pages (`previousOdometers` /
  `fillMileage`, `stationLedger`, `valueTankers` / `tankerLedger`, `invoiceViews`, `tyreTotals` / `invoicePay`,
  `purchasePay`, `billOutstanding` / `brokerAccounts`, `validityOf`, `currentDeployment`).
- **One-to-many** data has its own file (lines, allocations, histories), so no total is repeated on several rows. Every
  record is included — archived, inactive, ended and historical ones too; nothing is filtered by status or period.
- **Format:** the app's CSV convention (`src/lib/csv.ts`: RFC 4180 quoting, plain numbers, no ₹ or thousands
  separators), UTF-8 with a byte-order mark; dates `YYYY-MM-DD`, months `YYYY-MM`, times marked (UTC) in ISO 8601 UTC.
- **Not included** (named in `_README.txt`): the audit trail, accounts / roles / customer access, Expense import batches,
  the internal "Diesel Tanker" fuel source, Maintenance bill file contents (listed, kept in Storage), Supabase Auth /
  Storage / schema objects.
- `npm run check:business-export` checks it against the ERP (labels, completeness, values, totals, restricted roles,
  20,000+ fills). **For reading and analysis — restore uses the JSON file.** Limits: stored ZIP up to 4 GB. Excel may
  show long numbers in scientific notation; import with Data → From Text/CSV to keep text as text.

### SQL alternative

`supabase/scripts/02-backup-business-data.sql`, SQL Editor, default role (`postgres`): the same format, coverage and
checksums, in one result cell (`backup`) — copy it into a `.json` file. It refuses if the role can't see every row or a
table can't be read. The function is `STABLE`, so every table is read from the snapshot of the one `select` that calls
it. A very large database may be slow or cut off in the browser's result cell; a cut-off copy isn't valid JSON and the
restore refuses it — use the Settings button or a CLI dump then.

## 2–4. Schema objects, roles and Supabase Auth

From a trusted machine, with the Supabase CLI linked to the project and the database password (never in the repository,
a shared drive or chat; store the files **encrypted** — the Auth file holds tokens):

```sh
supabase db dump --linked -f schema-<date>.sql                              # 2. schema objects (app schemas)
supabase db dump --linked --role-only -f roles-<date>.sql                   # 3. roles
supabase db dump --linked --data-only --schema auth -f auth-<date>.sql      # 4. Auth users and identities
```

(With plain PostgreSQL tools the equivalents are `pg_dump --schema-only --no-owner --exclude-schema=<each platform schema>`,
`pg_dumpall --roles-only --no-role-passwords` and `pg_dump --data-only --schema=auth`, using a `pg_dump` at least as new
as the server.)

**Verified locally (4 Dec 2026)** with `pg_dump` / `pg_dumpall` / `psql` 18.6 against PGlite: a source with every
migration, data, and a brand-new schema, table and column that **no migration contains** → schema, roles and Auth data
dumped → a target built **only from those dumps** (schema applied with `ON_ERROR_STOP=1`: 179 RLS policies, 90 triggers,
113 functions) → the JSON backup restored into it: every table's count and checksum equal to the source, the new schema
included, the audit trigger active on the target, 2 Auth users present. (PGlite's socket server can't take `COPY … FROM
STDIN`, so that run dumped the Auth data with `--inserts`; real PostgreSQL takes either.) **Not verified** against a
real Supabase project: the CLI commands above, and Supabase's real `auth` schema (more tables than the stand-in).

Without the Auth dump: restore the accounts as INVITED (no `user_id`) and let each person sign in with Google again
(`link_google_account`). The JSON's restore refuses `profiles` rows whose `user_id` has no `auth.users` row.

## 5. Storage files

Since 4 Dec 2026 the app uploads Maintenance bill files to the private bucket `maintenance-bills` (once migrations
20261202000100 / 0200 are applied). The backup's `storage` list names every bucket and object, and
`ops.maintenance_attachments` names each bill file's path. Download each bucket (Dashboard → Storage, or
`supabase storage cp -r ss:///<bucket> ./<bucket> --experimental --linked`) into a folder next to the JSON file, and
check the object count and sizes against the list. **Not verified** (no local Storage API). A deleted bill's or removed
file's object leaves the bucket through the file-cleanup queue (`ops.maintenance_storage_purges`, never deleted).

## Restore (local, disposable database only)

1. Build an empty target with the **same schema** as the backup: from the same migrations (e.g. a local Supabase:
   `supabase start`, or PostgreSQL with stand-in auth / storage schemas), **or from the schema and roles dumps above**
   (needed when the source had tables no migration creates). Its `schema_version` must equal the file's.
2. Restore Auth first if the file has accounts with `user_id` (part 4).
3. Check: `npm run backup:restore -- --file <backup.json> --database-url postgres://postgres:postgres@127.0.0.1:54322/postgres`
   prints the pre-restore report: format and version, manifest, counts, duplicate keys, and the schema **table by table,
   column by column** — a table or column in the file but not the target (its data would be lost), in the target but not
   the file, or of another type, is **refused by name**; nothing is silently discarded.
4. `--dry-run`: restores inside a transaction, verifies, rolls back.
5. `--confirm REPLACE-ALL-APPLICATION-DATA`: one transaction — triggers off for the load (the restored audit trail is the
   original), every backup table replaced with its original ids and values (generated columns recomputed, identity values
   kept, sequences moved on, partitioned rows routed), every foreign key checked, every table's count and checksum = the
   file's — then COMMIT; any failure rolls everything back.
6. Upload Storage files (part 5) if any.

The tool refuses any non-local database: the URL must name one host explicitly — localhost, 127.0.0.1, ::1 or a socket
directory — with no `host` / `hostaddr` / `service` query parameter and no non-local `PGHOST` / `PGHOSTADDR` /
`PGSERVICE` in the environment; it connects with exactly those validated parts (never the raw URL); the server must see
the connection on its loopback (or a socket) — or, behind a Docker / Podman port mapping, on a private bridge address
while proving it runs in a container; and the role must be a superuser (Supabase's hosted `postgres` is not). **Limit:**
a `localhost` port forwarded by an SSH tunnel to another server's own localhost, or to a container on another machine,
can't be told apart from a local database — never run the restore with such a tunnel open. No user can restore a full
backup through the ERP. Restoring into Production is not supported by this tool; Production recovery uses Supabase's
own backups / point-in-time recovery, or a separately authorised procedure.

## Keeping it complete

See CLAUDE.md, "Database backup maintenance": new tables, columns, schemas and modules are included automatically;
`npm run check:system-backup` proves it (a brand-new schema, tables and column, exported and restored with the backup
code untouched). What still needs the developer: Dev read access to new tables (RLS / grants), a new platform schema or
extension in the platform list (three places, kept equal by the check), a column type JSON can't carry exactly, and the
separate procedures for Auth, Storage and schema objects.
