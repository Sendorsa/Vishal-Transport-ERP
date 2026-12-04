-- Complete database backup — verification (owner, 3 Dec 2026). Two READ-ONLY, DEV-ONLY functions for Settings → Data →
-- "Complete database backup", which runs as the signed-in Dev under row level security (no bypass, no service key):
--   private.backup_row_counts()       — every application table's exact row count, counted past RLS, so the export can
--                                       prove the rows Dev saw are all the rows (a hidden row fails the export);
--   private.backup_storage_manifest() — the list of Storage buckets and objects (names, types, sizes — never contents).
-- Both refuse any role but Dev (private.is_dev(), by name) and refuse to answer unless their owner (the role running this
-- migration) really sees every row (superuser or BYPASSRLS) — otherwise the counts would themselves be filtered. They
-- change nothing: no table, row, policy or permission is altered. Run ONCE in the Supabase Dashboard → SQL Editor as one
-- script; it opens its own transaction and stops (changing nothing) if it is already applied or a prerequisite is missing.
-- Independent of the Maintenance migrations. Rollback (manual): drop the two functions (see the end of this file).

begin;

do $$
begin
  if to_regprocedure('private.backup_row_counts()') is not null or to_regprocedure('private.backup_storage_manifest()') is not null then
    raise exception 'Backup verification migration stopped: it is already applied (fully or partly). Nothing was changed.';
  end if;
  if to_regprocedure('private.is_dev()') is null then
    raise exception 'Backup verification migration stopped: private.is_dev() is missing — apply the account migrations first. Nothing was changed.';
  end if;
  if not coalesce((select r.rolsuper or r.rolbypassrls from pg_roles r where r.rolname = current_user), false) then
    raise exception 'Backup verification migration stopped: the role running it (%) can''t see every row past row level security, so its counts would prove nothing. Nothing was changed.', current_user;
  end if;
end $$;

-- Every APPLICATION table, discovered (4 Dec 2026): every schema that isn't PostgreSQL's or the Supabase platform's — the
-- same rule as the backup (src/lib/server/backup/system-backup.ts APP_TABLE_WHERE, and 02); check:system-backup keeps
-- the three equal. A new module, schema or table is counted without changing this function.
create function private.backup_row_counts() returns table (table_name text, row_count bigint)
language plpgsql stable security definer set search_path = '' as $$
declare
  t record;
begin
  if not coalesce(private.is_dev(), false) then
    raise exception 'Only Dev can verify a complete backup.' using errcode = 'insufficient_privilege';
  end if;
  if not coalesce((select r.rolsuper or r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user), false) then
    raise exception 'The backup can''t be verified: the database function can''t see every row.' using errcode = 'insufficient_privilege';
  end if;
  for t in
    select n.nspname, c.relname from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and not c.relispartition
      and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' and n.nspname <> all (array['_analytics', '_realtime', '_supavisor', 'auth', 'cron', 'extensions', 'graphql', 'graphql_public', 'net', 'pgbouncer', 'pgmq', 'pgsodium', 'pgsodium_masks', 'pgtle', 'realtime', 'repack', 'storage', 'supabase_functions', 'supabase_migrations', 'tiger', 'tiger_data', 'topology', 'vault'])
      and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass and d.objid = c.oid and d.deptype = 'e')
    order by n.nspname collate "C", c.relname collate "C"
  loop
    table_name := t.nspname || '.' || t.relname;
    execute format('select count(*) from %I.%I', t.nspname, t.relname) into row_count;
    return next;
  end loop;
end $$;

create function private.backup_storage_manifest() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  buckets jsonb;
  objects jsonb;
begin
  if not coalesce(private.is_dev(), false) then
    raise exception 'Only Dev can list the Storage files of a backup.' using errcode = 'insufficient_privilege';
  end if;
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    return jsonb_build_object('status', 'no Supabase Storage tables on this database', 'contents_included', false, 'buckets', '[]'::jsonb, 'objects', '[]'::jsonb);
  end if;
  if not coalesce((select r.rolsuper or r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user), false)
     or not has_table_privilege(current_user, 'storage.buckets', 'SELECT') or not has_table_privilege(current_user, 'storage.objects', 'SELECT') then
    raise exception 'The Storage list can''t be made complete: the database function can''t read every Storage row.' using errcode = 'insufficient_privilege';
  end if;
  execute $q$select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'public', b.public, 'file_size_limit', b.file_size_limit,
                       'allowed_mime_types', b.allowed_mime_types, 'created_at', b.created_at) order by b.id collate "C"), '[]'::jsonb) from storage.buckets b$q$ into buckets;
  execute $q$select coalesce(jsonb_agg(jsonb_build_object('bucket', o.bucket_id, 'path', o.name, 'file_name', regexp_replace(o.name, '^.*/', ''),
                       'mimetype', o.metadata ->> 'mimetype', 'size', (o.metadata ->> 'size')::bigint, 'created_at', o.created_at, 'updated_at', o.updated_at)
                       order by o.bucket_id collate "C", o.name collate "C"), '[]'::jsonb) from storage.objects o$q$ into objects;
  return jsonb_build_object('status', 'list only — file CONTENTS are not in this backup; download them separately', 'contents_included', false,
                            'buckets', buckets, 'objects', objects);
end $$;

revoke all on function private.backup_row_counts(), private.backup_storage_manifest() from public, anon;
grant execute on function private.backup_row_counts(), private.backup_storage_manifest() to authenticated; -- each refuses all but Dev

commit;

/* ------------------------------------------------------------------ rollback (manual, reviewed; not part of the migration)
--   begin; drop function private.backup_row_counts(); drop function private.backup_storage_manifest(); commit;
-- The Settings complete backup then refuses (it can't prove completeness) until this migration is applied again.
*/
