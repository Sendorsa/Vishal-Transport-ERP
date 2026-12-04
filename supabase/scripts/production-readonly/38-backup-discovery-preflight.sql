-- READ-ONLY (one SELECT; changes nothing). What the complete backup's automatic discovery (4 Dec 2026) finds on THIS
-- database — run it in the SQL Editor before relying on the backup, and again after adding a schema or extension.
-- The rule is the one in src/lib/server/backup/system-backup.ts (APP_TABLE_WHERE), 02-backup-business-data.sql and
-- migration 20261203000000: every table of every schema except PostgreSQL's (pg_*, information_schema) and the Supabase
-- platform's (the list below), and except tables created by an extension; partitions are read through their parent.
--
-- One row per schema that holds tables:
--   decision        EXPORTED (application data) or SKIPPED (platform / extension) — check every SKIPPED schema really is
--                   Supabase's or an extension's, and every EXPORTED one really is the ERP's.
--   tables / rows   how many tables (and live rows, from statistics: an estimate) the backup will hold.
--   no_primary_key  tables without one (exported, ordered by content).
--   dev_unreadable  EXPORTED tables the Settings export (Dev, as `authenticated`) can't read — the Settings export stops on
--                   these by name (02 still has them); their migration must grant Dev read access.
--   rls_on          EXPORTED tables with row level security on (the Settings export proves Dev sees every row anyway).
with platform(s) as (
  select unnest(array['_analytics', '_realtime', '_supavisor', 'auth', 'cron', 'extensions', 'graphql', 'graphql_public', 'net', 'pgbouncer', 'pgmq', 'pgsodium', 'pgsodium_masks', 'pgtle', 'realtime', 'repack', 'storage', 'supabase_functions', 'supabase_migrations', 'tiger', 'tiger_data', 'topology', 'vault'])
), t as (
  select n.nspname as schema, c.oid, c.relname, c.relrowsecurity,
    (n.nspname not in (select s from platform)
      and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')) as exported,
    case when n.nspname in (select s from platform) then 'PostgreSQL / Supabase platform schema' else 'tables created by a PostgreSQL extension' end as skip_reason
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and not c.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
)
select schema,
  case when exported then 'EXPORTED' else 'SKIPPED — ' || skip_reason end as decision,
  count(*) as tables,
  sum(greatest(coalesce((select s.n_live_tup from pg_stat_user_tables s where s.relid = t.oid), 0), 0)) as rows_estimate,
  case when exported then coalesce(string_agg(relname, ', ' order by relname) filter (where not exists (select 1 from pg_index i where i.indrelid = t.oid and i.indisprimary)), '') end as no_primary_key,
  case when exported then coalesce(string_agg(relname, ', ' order by relname) filter (where not (has_schema_privilege('authenticated', schema, 'USAGE') and has_table_privilege('authenticated', t.oid, 'SELECT'))), '') end as dev_unreadable,
  case when exported then count(*) filter (where relrowsecurity) end as rls_on
from t
group by schema, exported, skip_reason
order by exported desc, schema;
