-- READ-ONLY. COMPLETE backup of every application table — every column, every row — as one JSON document
-- (format "vishal-erp-system-backup", version 2; the same format as Settings → Data → "Complete database backup", read by
-- the restore tool scripts/restore-system-backup.ts).
--
-- DISCOVERED, NEVER LISTED (4 Dec 2026): every table of every schema that isn't PostgreSQL's (pg_*, information_schema)
-- or the Supabase platform's (auth, storage, realtime, vault, extensions… — the `platform` list below) is exported, except
-- tables created by a PostgreSQL extension. A new module, schema, table or column is included WITHOUT editing this file.
-- The same rule is in src/lib/server/backup/system-backup.ts (APP_TABLE_WHERE) and migration 20261203000000;
-- check:system-backup keeps them equal. Every skipped schema that holds tables is NAMED in `skipped_schemas`.
-- CONSISTENT: every table is read from one database snapshot (the function is STABLE — see below).
-- WHAT IT HOLDS: every application table incl. public.profiles (accounts, roles, status), customer access, the audit
-- trail (with every deletion snapshot), archived / inactive / historical rows, settings and reference rows, empty tables,
-- tables without a primary key (ordered by content; duplicate rows kept) — no row filter of any kind. Values are the
-- database's own JSON: UUIDs, NULLs, timestamps (UTC), json/jsonb, exact numerics, enums, arrays, ranges, bytea and
-- special characters unchanged. Plus: row_counts, a checksum per table, a coverage manifest (every table with its columns
-- — name, type, not null, generated, identity — and primary key), schemas / skipped_schemas, the schema_version
-- fingerprint, the export time, and a Storage LIST (buckets and objects: names, types, sizes).
-- WHAT IT DOES NOT HOLD (also listed in the file's "excluded"): Supabase Auth (auth.users / identities / sessions — tokens;
-- preserve them with the administrative procedure, never here), Storage file CONTENTS (download them separately),
-- schema objects (functions, policies, triggers… — restore into a database built from supabase/migrations or a schema
-- dump). Procedures: docs/DATABASE_BACKUP_AND_RESTORE.md.
--
-- IT FAILS — exporting nothing — when: the role running it can't see every row past row level security (run it as the
-- SQL Editor's default role, postgres); a table can't be read.
--
-- HOW TO RUN: SQL Editor → paste this whole file → Run. The result is ONE row, column `backup`. Copy that cell into a
-- file named vishal-erp-complete-backup-<date>.json. LIMIT: the SQL Editor shows one result cell; for a large database
-- (check 34-data-volume.sql — the audit trail is the big one) a very large cell may be slow or cut off in the browser.
-- A cut-off copy is NOT valid JSON and the restore refuses it (its row counts and checksums won't match), so nothing is
-- restored wrongly — but prefer Settings → Data → "Complete database backup" (Dev), which pages through the tables and
-- downloads a checked file, or the Supabase CLI dump (docs/DATABASE_BACKUP_AND_RESTORE.md) for a large database.
-- ONE SNAPSHOT (review fix H1, 3 Dec 2026): the function is STABLE. PostgreSQL runs every query of a STABLE function
-- with the snapshot of the statement that called it (a VOLATILE one takes a fresh snapshot per query), so all tables are
-- read at the same instant even while the ERP is in use. A STABLE function may not write — this one only reads (catalog
-- lookups, SELECTs, set_config for the session's time zone, raise).
create or replace function pg_temp.vt_system_backup() returns jsonb language plpgsql stable as $fn$
declare
  -- PostgreSQL's / Supabase's own schemas — never ERP data (same list as system-backup.ts PLATFORM_SCHEMAS).
  platform constant text[] := array['_analytics', '_realtime', '_supavisor', 'auth', 'cron', 'extensions', 'graphql', 'graphql_public', 'net', 'pgbouncer', 'pgmq', 'pgsodium', 'pgsodium_masks', 'pgtle', 'realtime', 'repack', 'storage', 'supabase_functions', 'supabase_migrations', 'tiger', 'tiger_data', 'topology', 'vault'];
  sees_all boolean := coalesce((select r.rolsuper or r.rolbypassrls from pg_roles r where r.rolname = current_user), false);
  t record;
  key_expr text;
  n bigint;
  rows_json jsonb;
  hidden text;
  tables jsonb := '{}'::jsonb;
  row_counts jsonb := '{}'::jsonb;
  checksums jsonb := '{}'::jsonb;
  coverage jsonb := '[]'::jsonb;
  schemas jsonb;
  skipped jsonb;
  storage jsonb;
  fingerprint text;
begin
  perform set_config('timezone', 'UTC', true); -- timestamps always written in UTC (the checksums depend on it)

  -- The application tables are THE rule of system-backup.ts APP_TABLE_WHERE, repeated in each query below (a STABLE
  -- function can't keep them in a temp table).

  -- Every row must be visible: superuser / BYPASSRLS, or the owner of each table under (non-forced) row level security.
  select string_agg(n.nspname || '.' || c.relname, ', ' order by 1) into hidden
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and not c.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and n.nspname <> all (platform)
    and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.objid = c.oid and d.deptype = 'e')
    and c.relrowsecurity and not sees_all and (pg_get_userbyid(c.relowner) <> current_user or c.relforcerowsecurity);
  if hidden is not null then
    raise exception 'Backup stopped: row level security would hide rows from role % in %. Run this script as the SQL Editor''s default role (postgres). Nothing was exported.', current_user, hidden;
  end if;

  for t in
    select n.nspname as schema, n.nspname || '.' || c.relname as name, format('%I.%I', n.nspname, c.relname) as qname,
      coalesce((select jsonb_agg(jsonb_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'not_null', a.attnotnull,
                  'generated', a.attgenerated <> '', 'identity', a.attidentity <> '') order by a.attnum)
                from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped), '[]'::jsonb) as columns,
      coalesce((select jsonb_agg(a.attname order by array_position(i.indkey::int2[], a.attnum))
         from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey) where i.indrelid = c.oid and i.indisprimary), '[]'::jsonb) as pk,
      (select string_agg(format('x.%I', a.attname), ', ' order by array_position(i.indkey::int2[], a.attnum))
         from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey) where i.indrelid = c.oid and i.indisprimary) as pk_cols
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and not c.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and n.nspname <> all (platform)
      and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.objid = c.oid and d.deptype = 'e')
    order by n.nspname collate "C", c.relname collate "C"
  loop
    -- Backup order: the primary key as JSON text — or, without one, the whole row's JSON text (system-backup.ts keyExpr).
    key_expr := case when t.pk_cols is null then 'to_jsonb(x)::text collate "C"' else 'jsonb_build_array(' || t.pk_cols || ')::text collate "C"' end;
    begin
      execute format('select count(*), coalesce(jsonb_agg(to_jsonb(x) order by %s), ''[]''::jsonb) from %s x', key_expr, t.qname) into n, rows_json;
    exception when insufficient_privilege then
      raise exception 'Backup stopped: % can''t be read by role % (%). Nothing was exported.', t.name, current_user, sqlerrm;
    end;
    if jsonb_array_length(rows_json) <> n then
      raise exception 'Backup stopped: % returned % rows but counted %. Nothing was exported.', t.name, jsonb_array_length(rows_json), n;
    end if;
    tables := tables || jsonb_build_object(t.name, rows_json);
    row_counts := row_counts || jsonb_build_object(t.name, n);
    checksums := checksums || jsonb_build_object(t.name, md5(rows_json::text));
    coverage := coverage || jsonb_build_array(jsonb_build_object('table', t.name, 'schema', t.schema, 'status', 'exported', 'rows', n,
      'columns', t.columns, 'primary_key', t.pk,
      'note', case when t.pk_cols is null then 'no primary key: rows are ordered and checked by their full content; identical duplicate rows are kept' end));
  end loop;
  schemas := coalesce((select jsonb_agg(s order by s collate "C") from (select distinct e ->> 'schema' as s from jsonb_array_elements(coverage) e) x), '[]'::jsonb);

  -- Skipped schemas that hold tables — named, never silent (system-backup.ts SKIPPED_SCHEMAS_SQL).
  select coalesce(jsonb_agg(jsonb_build_object('schema', x.schema, 'tables', x.tables, 'reason', x.reason) order by x.schema collate "C", x.reason collate "C"), '[]'::jsonb) into skipped
  from (select n.nspname as schema, count(*)::int as tables,
          case when n.nspname = any (platform) then 'PostgreSQL / Supabase platform schema' else 'tables created by a PostgreSQL extension' end as reason
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p') and not c.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
          and not (n.nspname <> all (platform)
                   and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.objid = c.oid and d.deptype = 'e'))
        group by 1, 3) x;

  -- Storage: the LIST of buckets and objects only (contents can't be read by SQL).
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    storage := jsonb_build_object('status', 'no Supabase Storage tables on this database', 'contents_included', false, 'buckets', '[]'::jsonb, 'objects', '[]'::jsonb);
  elsif not sees_all or not has_table_privilege('storage.buckets', 'SELECT') or not has_table_privilege('storage.objects', 'SELECT') then
    raise exception 'Backup stopped: role % can''t list every Storage bucket and object. Nothing was exported.', current_user;
  else
    execute $q$select jsonb_build_object('status', 'list only — file CONTENTS are not in this backup; download them separately', 'contents_included', false,
        'buckets', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'public', b.public, 'file_size_limit', b.file_size_limit,
                      'allowed_mime_types', b.allowed_mime_types, 'created_at', b.created_at) order by b.id collate "C"), '[]'::jsonb) from storage.buckets b),
        'objects', (select coalesce(jsonb_agg(jsonb_build_object('bucket', o.bucket_id, 'path', o.name, 'file_name', regexp_replace(o.name, '^.*/', ''),
                      'mimetype', o.metadata ->> 'mimetype', 'size', (o.metadata ->> 'size')::bigint, 'created_at', o.created_at, 'updated_at', o.updated_at)
                      order by o.bucket_id collate "C", o.name collate "C"), '[]'::jsonb) from storage.objects o))$q$ into storage;
  end if;

  -- The schema fingerprint (the same expression as src/lib/server/backup/system-backup.ts SCHEMA_FINGERPRINT_SQL).
  select 'md5:' || md5(coalesce(string_agg(n.nspname || '.' || c.relname || '.' || a.attname || ':' || format_type(a.atttypid, a.atttypmod)
      || case when a.attgenerated <> '' then ':generated' else '' end, ',' order by n.nspname collate "C", c.relname collate "C", a.attname collate "C"), '')) into fingerprint
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where c.relkind in ('r', 'p') and not c.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and n.nspname <> all (platform)
    and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.objid = c.oid and d.deptype = 'e');

  return jsonb_build_object(
    'format', 'vishal-erp-system-backup',
    'format_version', 2,
    'source', 'sql-script',
    'exported_at', to_jsonb(now()) #>> '{}',
    'schema_version', fingerprint,
    'scope', 'complete system backup: every application table (discovered), every column, every row',
    'row_verification', 'run as role ' || current_user || ', which sees every row (superuser / BYPASSRLS / owner)',
    'schemas', schemas,
    'skipped_schemas', skipped,
    'row_counts', row_counts,
    'checksums', checksums,
    'coverage', coverage,
    'storage', storage,
    'excluded', jsonb_build_array(
      'Supabase Auth (auth.users, auth.identities, sessions): sign-in identities and tokens — preserve them with the administrative procedure (docs/DATABASE_BACKUP_AND_RESTORE.md), never in this file. public.profiles (accounts, roles, status) IS included.',
      'Storage file contents: only the list of buckets and objects (`storage`). Download the files themselves separately (docs).',
      'Schema objects (functions, triggers, policies, constraints, indexes, enums, grants, roles): restore into a database built from supabase/migrations (or a schema dump) with the same schema_version (docs).',
      'PostgreSQL''s and Supabase''s own schemas and extension-owned tables: each skipped schema that holds tables is named in `skipped_schemas`.'),
    'tables', tables);
end $fn$;

select pg_temp.vt_system_backup() as backup;
