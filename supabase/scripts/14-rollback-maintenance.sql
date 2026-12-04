-- DESTRUCTIVE — ROLLBACK of 20261202000200_maintenance_storage.sql and 20261202000100_maintenance_schema.sql
-- (Vehicle Service → Maintenance). NOT read-only. Prepared for review — run only on the owner's decision, in the Supabase
-- Dashboard → SQL Editor, as one script.
--
-- Only while Maintenance holds NO data, NO file and NO audit history: it stops (and changes nothing) if any Maintenance
-- table has a row (the file-cleanup queue included — even completed rows), if bucket maintenance-bills holds any object,
-- or if audit.events holds any event of module 'Maintenance'. Those events are append-only: after a rollback they would
-- stay, mapped to the Audit Log's own permission. With data or history, a rollback needs the owner's approval and a
-- backup first (02-backup-business-data.sql), and this script must not be edited to skip a check.
--
-- What it does, in one transaction (all or nothing):
--   1. drops the three Storage rules on storage.objects and the six functions of 20261202000200;
--   2. drops the five Maintenance tables (their triggers, policies, indexes and grants go with them) and the eleven
--      functions of 20261202000100;
--   3. deletes the `maintenance` permission rows (OWNER, EMPLOYEE, EMP1 — maintenance:*);
--   4. rebuilds private.module_resource from its current text WITHOUT the Maintenance line (every other mapping kept and
--      verified), drops the two restrictive "Maintenance events" rules (read, write) on audit.events, and unwraps
--      private.changed_modules back to its exact previous text.
-- It does NOT delete the (empty) bucket row: Supabase refuses SQL deletes from storage tables. Delete bucket
-- maintenance-bills afterwards in Dashboard → Storage (or the Storage API); 35-maintenance-preflight.sql then reports
-- every CHECK row OK again and the two migrations can be applied again unchanged.
-- ORDER: deploy the app version WITHOUT Maintenance on the shared database first.

begin;

do $$
begin
  if to_regclass('ops.maintenance_invoices') is null then
    raise exception 'Maintenance rollback stopped: 20261202000100_maintenance_schema.sql is not applied (or already rolled back). Nothing was changed.';
  end if;
  if exists (select 1 from ops.maintenance_masters) or exists (select 1 from ops.maintenance_invoices) or exists (select 1 from ops.maintenance_invoice_items)
     or exists (select 1 from ops.maintenance_attachments) or exists (select 1 from ops.maintenance_storage_purges) then
    raise exception 'Maintenance rollback stopped: Maintenance holds data (or its file-cleanup queue has rows). A rollback with data needs the owner''s approval and a backup first. Nothing was changed.';
  end if;
  -- "The bucket is empty" is believed only from a full view of Storage (review, 3 Dec 2026): the role running this must
  -- read storage.objects past its row level security, or files could look absent.
  if not coalesce((select r.rolsuper or r.rolbypassrls from pg_roles r where r.rolname = current_user), false)
     or not has_table_privilege(current_user, 'storage.objects', 'SELECT') or not has_table_privilege(current_user, 'storage.buckets', 'SELECT') then
    raise exception 'Maintenance rollback stopped: the role running it (%) can''t read storage.objects past its row level security, so it can''t prove bucket maintenance-bills is empty. Nothing was changed.', current_user;
  end if;
  if exists (select 1 from storage.objects where bucket_id = 'maintenance-bills') then
    raise exception 'Maintenance rollback stopped: bucket maintenance-bills still holds % file(s). Nothing was changed.',
      (select count(*) from storage.objects where bucket_id = 'maintenance-bills');
  end if;
  if exists (select 1 from audit.events where module = 'Maintenance') then
    raise exception 'Maintenance rollback stopped: the audit trail holds % Maintenance event(s). They are append-only and would stay. A rollback now needs the owner''s approval. Nothing was changed.',
      (select count(*) from audit.events where module = 'Maintenance');
  end if;
end $$;

/* 1. Storage rules and functions (20261202000200), when applied */
drop policy if exists "Maintenance bills: read" on storage.objects;
drop policy if exists "Maintenance bills: upload" on storage.objects;
drop policy if exists "Maintenance bills: delete" on storage.objects;
drop function if exists private.maintenance_object_ok(text, text);
drop function if exists private.maintenance_expire_pending();
drop function if exists private.maintenance_purge_claim(integer);
drop function if exists private.maintenance_purge_finish(bigint, text);
drop function if exists private.maintenance_purge_retry(bigint[]);
drop function if exists private.maintenance_enqueue_orphans();

/* 2. tables (children first) and their trigger functions */
drop table ops.maintenance_storage_purges;
drop table ops.maintenance_attachments;
drop table ops.maintenance_invoice_items;
drop table ops.maintenance_invoices;
drop table ops.maintenance_masters;
drop function private.maintenance_invoice_guard();
drop function private.maintenance_item_guard();
drop function private.maintenance_invoice_lines();
drop function private.maintenance_invoice_company();
drop function private.maintenance_edit_reason();
drop function private.maintenance_item_delete_guard();
drop function private.maintenance_attachment_guard();
drop function private.maintenance_attachment_audit();
drop function private.maintenance_attachment_enqueue();
drop function private.maintenance_purge_guard();
drop function private.maintenance_storage_readable();

/* 3. permission rows */
delete from core.role_permissions where permission like 'maintenance%';

/* 4a. the audit read rule and the change polling, back to before */
drop policy "Maintenance events: Maintenance access only" on audit.events;
drop policy "Maintenance events: written with Maintenance access only" on audit.events;
do $$
declare
  src text := (select prosrc from pg_proc where oid = 'private.changed_modules(timestamp with time zone)'::regprocedure);
  head constant text := E'\n  select m from (';
  tail constant text := E') as maintenance_filter (m)\n  where m <> ''Maintenance'' or private.can(''maintenance'', ''view'')\n';
begin
  if left(src, length(head)) <> head or right(src, length(tail)) <> tail then
    raise exception 'Maintenance rollback stopped: private.changed_modules is not in the form the migration wrote. Nothing was changed.';
  end if;
  execute format('create or replace function private.changed_modules(p_since timestamptz) returns setof text language sql stable security definer set search_path = '''' as %L',
                 substr(src, length(head) + 1, length(src) - length(head) - length(tail)));
end $$;

/* 4b. module_resource without the Maintenance line — every other mapping kept, verified */
do $$
declare
  src text := (select prosrc from pg_proc where oid = 'private.module_resource(text)'::regprocedure);
  line constant text := 'when ''Maintenance'' then ''maintenance''' || chr(10) || '    ';
  names text[];
  before_map jsonb;
  after_map jsonb;
begin
  if (length(src) - length(replace(src, line, ''))) <> length(line) then
    raise exception 'Maintenance rollback stopped: private.module_resource does not hold the Maintenance line exactly once in the form the migration wrote. Nothing was changed.';
  end if;
  select coalesce(array_agg(m[1]), '{}') into names from regexp_matches(replace(src, line, ''), 'when ''([^'']+)'' then', 'g') as m;
  execute 'select coalesce(jsonb_object_agg(x, private.module_resource(x)), ''{}'') from unnest($1) x' into before_map using names;
  execute format('create or replace function private.module_resource(module text) returns text language sql immutable set search_path = '''' as %L', replace(src, line, ''));
  execute 'select coalesce(jsonb_object_agg(x, private.module_resource(x)), ''{}'') from unnest($1) x' into after_map using names;
  if after_map is distinct from before_map or private.module_resource('Maintenance') <> 'audit' then
    raise exception 'Maintenance rollback stopped: rebuilding private.module_resource would change another mapping. Nothing was changed.';
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname like 'maintenance%')
     or exists (select 1 from pg_policies where policyname ilike 'maintenance%') or exists (select 1 from core.role_permissions where permission like 'maintenance%') then
    raise exception 'Maintenance rollback incomplete — aborting, nothing changed.';
  end if;
end $$;

commit;
