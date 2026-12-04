-- READ-ONLY. Pre-flight for 20261202000100_maintenance_schema.sql and 20261202000200_maintenance_storage.sql (Vehicle
-- Service → Maintenance). Run BEFORE them in the Supabase SQL Editor of project dqnoducqiootfvkzskhu: every CHECK row OK.
-- One SELECT over the system catalogs and a few counts (no business record is shown); the first line makes the whole run
-- read-only in PostgreSQL itself. A STOP names what is missing or already there — apply nothing until it is resolved.
-- Note the INFO rows (send them with the result). After a rollback (14-rollback-maintenance.sql + deleting the empty
-- bucket) every CHECK row is OK again.
--
-- Output: check_no | check_name | expected | actual | status (OK / STOP; INFO = facts to note).
set transaction read only;
select check_no, check_name, expected, actual,
       case when kind = 'INFO' then 'INFO' when actual = expected then 'OK' else 'STOP' end as status
from (values
  (1, 'CHECK', 'database', 'postgres', current_database()::text),
  (2, 'CHECK', 'schemas core, ops, audit, private', 'present',
      (select coalesce('missing: ' || string_agg(s, ', '), 'present') from unnest(array['core', 'ops', 'audit', 'private']) s where to_regnamespace(s) is null)),
  (3, 'CHECK', 'signed-in users (authenticated) may use schema ops', 'yes',
      case when to_regnamespace('ops') is null then 'schema missing' when has_schema_privilege('authenticated', 'ops', 'USAGE') then 'yes' else 'no' end),
  (4, 'CHECK', 'shared helpers (ids, role, permissions, month lock, audit, delete rule)', 'present',
      (select coalesce('missing: ' || string_agg(f, ', '), 'present') from unnest(array[
        'private.new_id(text)', 'private.current_profile_id()', 'private.erp_role()', 'private.can(text,text)', 'private.month_open(date)',
        'private.touch_updated_at()', 'private.module_resource(text)', 'private.require_audit_event()', 'private.require_parent_audit_event()',
        'private.edit_delete_guard()', 'private.is_same_day_undo(text,text,date)']) f
       where to_regprocedure(f) is null)),
  (5, 'CHECK', 'private.can: delete only for the Owner and Dev (16 Nov 2026)', 'yes',
      case when to_regprocedure('private.can(text,text)') is not null
             and (select prosrc from pg_proc where oid = to_regprocedure('private.can(text,text)')) like '%action <> ''delete'' or coalesce(private.erp_role() in (''OWNER'', ''DEV''), false)%'
           then 'yes' else 'no' end),
  (6, 'CHECK', 'tables the migration links to', 'present',
      (select coalesce('missing: ' || string_agg(t, ', '), 'present') from unnest(array[
        'core.vehicles', 'core.customers', 'core.vehicle_assignments', 'core.role_permissions', 'core.month_locks', 'public.profiles', 'audit.events']) t
       where to_regclass(t) is null)),
  (7, 'CHECK', 'id column types the foreign keys need', 'customers.id text, profiles.id uuid, vehicles.id text',
      (select coalesce(string_agg(c.relname || '.id ' || format_type(a.atttypid, a.atttypmod), ', ' order by c.relname), 'missing')
       from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
       where a.attname = 'id' and not a.attisdropped and (n.nspname, c.relname) in (('core', 'vehicles'), ('core', 'customers'), ('public', 'profiles')))),
  (8, 'CHECK', 'vehicle assignments: columns and the no-overlap rule (one company per vehicle per day)',
      'customer_id text null, end_date date null, start_date date not null, vehicle_id text not null · no overlap',
      (select coalesce(string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else ' null' end, ', ' order by a.attname), 'missing')
       from pg_attribute a where a.attrelid = to_regclass('core.vehicle_assignments') and not a.attisdropped and a.attname in ('vehicle_id', 'customer_id', 'start_date', 'end_date'))
      || case when exists (select 1 from pg_constraint where conname = 'vehicle_assignments_no_overlap' and contype = 'x' and conrelid = to_regclass('core.vehicle_assignments'))
              then ' · no overlap' else ' · OVERLAP RULE MISSING' end),
  (9, 'CHECK', 'audit.events columns and actions used', 'present',
      (select coalesce('missing: ' || string_agg(x, ', '), 'present') from (
         select 'column ' || col as x from unnest(array['txid', 'actor_kind', 'action', 'module', 'record_type', 'record_id', 'before', 'after', 'reason']) col
         where not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('audit.events') and a.attname = col and not a.attisdropped)
         union all
         select 'action ' || v from unnest(array['CREATED', 'UPDATED', 'DELETED', 'ARCHIVED', 'RESTORED']) v
         where not exists (select 1 from pg_enum e where e.enumtypid = to_regtype('audit.action')::oid and e.enumlabel = v)) m)),
  (10, 'CHECK', 'Expense (20261128000000) and EMP 1 role + profile (20261129000000 / 20261129000100) applied — they would refuse to run after Maintenance', 'present',
      case when to_regclass('expense.entries') is not null and exists (select 1 from pg_enum where enumtypid = to_regtype('public.erp_role')::oid and enumlabel = 'EMP1')
                and to_regprocedure('private.expense_section_ok(text)') is not null then 'present' else 'missing' end),
  (11, 'CHECK', 'module_resource in the form the migration extends (one else ''audit'', immutable, empty search_path)', 'yes',
      coalesce((select case when provolatile = 'i' and proconfig = array['search_path=""'] and prosrc not like '%''Maintenance''%'
                             and (length(prosrc) - length(replace(prosrc, 'else ''audit'' end', ''))) = length('else ''audit'' end') then 'yes' else 'no' end
                from pg_proc where oid = to_regprocedure('private.module_resource(text)')), 'missing')),
  (12, 'CHECK', 'Supabase Storage tables, bucket settings, row level security on storage.objects', 'present',
      case when to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then 'missing'
           when exists (select col from unnest(array['public', 'file_size_limit', 'allowed_mime_types']) col
                        where not exists (select 1 from pg_attribute a where a.attrelid = to_regclass('storage.buckets') and a.attname = col and not a.attisdropped)) then 'bucket settings missing'
           when not (select relrowsecurity from pg_class where oid = to_regclass('storage.objects')) then 'row level security off'
           else 'present' end),
  (13, 'CHECK', 'the role running the migrations reads storage.objects / storage.buckets fully (SELECT, and superuser or BYPASSRLS) — the attachment checks and file cleanup need it', 'yes',
      (select case when (rolsuper or rolbypassrls) and has_table_privilege(current_user, 'storage.objects', 'SELECT') and has_table_privilege(current_user, 'storage.buckets', 'SELECT')
                   then 'yes' else 'no' end from pg_roles where rolname = current_user)),
  (14, 'CHECK', 'Maintenance not applied yet: tables, functions, triggers, permission rows', 'none',
      coalesce((select string_agg(x, ', ') from (
         select t as x from unnest(array['ops.maintenance_masters', 'ops.maintenance_invoices', 'ops.maintenance_invoice_items',
                                         'ops.maintenance_attachments', 'ops.maintenance_storage_purges']) t where to_regclass(t) is not null
         union all select 'function ' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('private', 'public', 'ops') and p.proname like 'maintenance%'
         union all select 'trigger ' || tgname from pg_trigger where not tgisinternal and tgname like 'maintenance%'
         union all select 'permission ' || role::text || ':' || permission from core.role_permissions where permission like 'maintenance%'
         union all select 'audit policy ' || policyname from pg_policies where schemaname = 'audit' and policyname ilike 'maintenance%') m), 'none')),
  (15, 'CHECK', 'bucket maintenance-bills and its access rules not created yet', 'none',
      coalesce((select string_agg(x, ', ') from (
         select 'bucket' as x from storage.buckets where id = 'maintenance-bills'
         union all select 'policy ' || policyname from pg_policies where schemaname = 'storage' and policyname ilike 'maintenance%') m), 'none')),
  (16, 'INFO', 'Maintenance audit events already in the trail (0 expected)', '',
      (select count(*)::text from audit.events where module = 'Maintenance')),
  (17, 'INFO', 'Tyre permission rows (Maintenance gets the same audience)', '',
      (select coalesce(string_agg(role::text || ':' || permission, ', ' order by role::text), 'none') from core.role_permissions where permission like 'tyres%')),
  (18, 'INFO', 'module_resource mappings today', '',
      (select string_agg(m[1], ', ') from pg_proc, regexp_matches(prosrc, 'when ''([^'']+)'' then', 'g') m where oid = to_regprocedure('private.module_resource(text)'))),
  (19, 'INFO', 'existing buckets · files · access rules on storage.objects', '',
      (select coalesce((select string_agg(id || case when public then ' (public)' else ' (private)' end, ', ' order by id) from storage.buckets), 'no bucket')
              || ' · ' || (select count(*) from storage.objects) || ' files · '
              || coalesce((select string_agg(policyname, ', ' order by policyname) from pg_policies where schemaname = 'storage' and tablename = 'objects'), 'no rule'))),
  (20, 'INFO', 'triggers on the Storage tables (a "protect delete" one blocks SQL deletes of files)', '',
      (select coalesce(string_agg(c.relname || '.' || t.tgname, ', ' order by c.relname, t.tgname), 'none')
       from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'storage' and not t.tgisinternal)),
  -- Maintenance is Dev only (owner, 3 Dec 2026): it gets no permission row, so a role holding '*' would get it.
  (21, 'CHECK', 'only DEV holds ''*'' (Maintenance is Dev only without any permission row)', 'DEV',
      (select coalesce(string_agg(role::text, ', ' order by role::text), 'none') from core.role_permissions where permission = '*')),
  (22, 'CHECK', 'change polling (private.changed_modules) in the form the migration wraps', 'yes',
      coalesce((select case when l.lanname = 'sql' and p.provolatile = 's' and p.prosecdef and p.proretset and p.proconfig = array['search_path=""']
                             and p.prosrc not like '%Maintenance%' and p.prosrc not like '%;%' then 'yes' else 'no' end
                from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = to_regprocedure('private.changed_modules(timestamp with time zone)')), 'missing'))
) as t(check_no, kind, check_name, expected, actual)
order by check_no;
