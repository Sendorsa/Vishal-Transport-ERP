-- READ-ONLY. Post-apply check for 20261202000100_maintenance_schema.sql and 20261202000200_maintenance_storage.sql
-- (Vehicle Service → Maintenance). Run AFTER both, in the Supabase SQL Editor of project dqnoducqiootfvkzskhu: every
-- CHECK row OK. One SELECT over the system catalogs and counts; the first line makes the run read-only in PostgreSQL
-- itself. Then run 10-adblue-vendors-post-apply.sql (every deletable table classified, Maintenance's too).
--
-- Output: check_no | check_name | expected | actual | status (OK / STOP; INFO = facts to note).
set transaction read only;
select check_no, check_name, expected, actual,
       case when kind = 'INFO' then 'INFO' when actual = expected then 'OK' else 'STOP' end as status
from (values
  (1, 'CHECK', 'database', 'postgres', current_database()::text),
  (2, 'CHECK', 'the five Maintenance tables, row level security on each', 'maintenance_attachments, maintenance_invoice_items, maintenance_invoices, maintenance_masters, maintenance_storage_purges',
      (select coalesce(string_agg(c.relname, ', ' order by c.relname), 'none') from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'ops' and c.relname like 'maintenance%' and c.relkind = 'r' and c.relrowsecurity)),
  (3, 'CHECK', 'Maintenance permission rows (owner, 4 Dec 2026): Owner, Employee, EMP 1 — delete stays Owner / Dev (private.can); Dev holds *', 'EMP1:maintenance:*, EMPLOYEE:maintenance:*, OWNER:maintenance:*',
      (select coalesce(string_agg(role::text || ':' || permission, ', ' order by role::text), 'none') from core.role_permissions where permission like 'maintenance%')),
  (4, 'CHECK', 'module_resource: Maintenance added, Tyre and the fallback unchanged', 'maintenance · tyres · audit',
      (xpath('/row/c/text()', query_to_xml('select private.module_resource(''Maintenance'') || '' · '' || private.module_resource(''Tyre'') || '' · '' || private.module_resource(''No such module'') as c', false, true, '')))[1]::text),
  -- Two repository states: after 20261202000100 / 0200, and after 20261205000100 (the discount extends maintenance_edit_reason).
  (5, 'CHECK', 'Maintenance functions = repository (fingerprint of all 17; with or without the discount migration 20261205000100)', 'repository',
      (select case fp when '17 · f2c0e73ebc5fdcfb9bfccab772d3f0bc' then 'repository' when '17 · acf02af78e6d290640d6dd4685262ed3' then 'repository' else fp end
       from (select count(*) || ' · ' || md5(string_agg(p.proname || ':' || md5(p.prosrc), ',' order by p.proname)) fp from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'private' and p.proname like 'maintenance%') x)),
  (6, 'CHECK', 'triggers on the Maintenance tables', '18',
      (select count(*)::text from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'ops' and c.relname like 'maintenance%' and not t.tgisinternal)),
  (7, 'CHECK', 'access rules (policies) per table', 'maintenance_attachments 4, maintenance_invoice_items 4, maintenance_invoices 4, maintenance_masters 3, maintenance_storage_purges 1',
      (select string_agg(tablename || ' ' || n, ', ' order by tablename) from (select tablename, count(*) n from pg_policies where schemaname = 'ops' and tablename like 'maintenance%' group by tablename) x)),
  (8, 'CHECK', 'delete rules use private.can(''maintenance'', ''delete'') (Owner / Dev); items also inside an audited edit', 'maintenance_attachments: delete, maintenance_invoice_items: delete+edit, maintenance_invoices: delete',
      (select string_agg(tablename || ': ' || case when qual like '%''edit''%' then 'delete+edit' else 'delete' end, ', ' order by tablename)
       from pg_policies where schemaname = 'ops' and tablename like 'maintenance%' and cmd = 'DELETE' and qual like '%private.can(''maintenance''::text, ''delete''::text)%')),
  (9, 'CHECK', 'signed-in users can never delete list entries or touch the cleanup queue directly', 'none',
      coalesce((select string_agg(table_name || ':' || privilege_type, ', ' order by table_name, privilege_type) from information_schema.role_table_grants
                where grantee = 'authenticated' and table_schema = 'ops'
                  and ((table_name = 'maintenance_masters' and privilege_type in ('DELETE', 'TRUNCATE'))
                       or (table_name = 'maintenance_storage_purges' and privilege_type <> 'SELECT'))), 'none')),
  (10, 'CHECK', 'no grant to anon on Maintenance tables or functions', '0',
      ((select count(*) from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'ops' and table_name like 'maintenance%')
       + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname like 'maintenance%' and has_function_privilege('anon', p.oid, 'execute')))::text),
  (11, 'CHECK', 'functions signed-in users may call (each checks the permission itself)', 'maintenance_enqueue_orphans, maintenance_expire_pending, maintenance_object_ok, maintenance_purge_claim, maintenance_purge_finish, maintenance_purge_retry',
      (select string_agg(p.proname, ', ' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname like 'maintenance%' and has_function_privilege('authenticated', p.oid, 'execute'))),
  (12, 'CHECK', 'bucket maintenance-bills: private, 10 MB, JPG / PNG / PDF', 'private · 10485760 · application/pdf,image/jpeg,image/png',
      coalesce((select case when public then 'PUBLIC' else 'private' end || ' · ' || file_size_limit || ' · ' || (select string_agg(m, ',' order by m) from unnest(allowed_mime_types) m)
                from storage.buckets where id = 'maintenance-bills'), 'missing')),
  (13, 'CHECK', 'Storage rules on the bucket: read, upload, delete — no update', 'Maintenance bills: delete [DELETE], Maintenance bills: read [SELECT], Maintenance bills: upload [INSERT]',
      (select coalesce(string_agg(policyname || ' [' || cmd || ']', ', ' order by policyname), 'none') from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname ilike 'maintenance%')),
  (14, 'CHECK', 'the duplicate-warning index (supplier + normalised invoice number), never unique', 'present, not unique',
      coalesce((select case when indisunique then 'UNIQUE' else 'present, not unique' end from pg_index where indexrelid = to_regclass('ops.maintenance_invoices_duplicate_idx')), 'missing')),
  (15, 'CHECK', 'the role that owns the functions reads storage.objects / storage.buckets fully (SELECT, superuser or BYPASSRLS)', 'yes',
      (select case when (r.rolsuper or r.rolbypassrls) and has_table_privilege(r.oid, 'storage.objects', 'SELECT') and has_table_privilege(r.oid, 'storage.buckets', 'SELECT')
                   then 'yes' else 'no' end from pg_roles r join pg_proc p on p.proowner = r.oid
       where p.oid = to_regprocedure('private.maintenance_attachment_guard()'))),
  (16, 'INFO', 'Maintenance rows: lists · invoices · items · attachments · queued files (0 right after applying)', '',
      (select (select count(*) from ops.maintenance_masters) || ' · ' || (select count(*) from ops.maintenance_invoices) || ' · ' || (select count(*) from ops.maintenance_invoice_items)
              || ' · ' || (select count(*) from ops.maintenance_attachments) || ' · ' || (select count(*) from ops.maintenance_storage_purges))),
  (17, 'INFO', 'files in bucket maintenance-bills', '',
      (select count(*)::text from storage.objects where bucket_id = 'maintenance-bills')),
  (18, 'CHECK', 'the AdBlue profiles reach no Maintenance (no maintenance row, no *)', 'none',
      (select coalesce(string_agg(role::text || ':' || permission, ', ' order by role::text), 'none') from core.role_permissions
       where role::text in ('TATA_ADBLUE', 'ADBLUE') and (permission like 'maintenance%' or permission = '*'))),
  (19, 'CHECK', 'Maintenance audit events read and written only with Maintenance access (restrictive rules; the existing rules unchanged)', 'Maintenance events: Maintenance access only [SELECT, RESTRICTIVE], Maintenance events: written with Maintenance access only [INSERT, RESTRICTIVE]',
      (select coalesce(string_agg(policyname || ' [' || cmd || ', ' || permissive || ']', ', ' order by policyname), 'missing') from pg_policies where schemaname = 'audit' and tablename = 'events' and policyname ilike 'maintenance%')),
  (20, 'CHECK', 'change polling names Maintenance only to roles with Maintenance access', 'yes',
      (select case when prosrc like '%maintenance_filter%' and prosrc like '%private.can(''maintenance'', ''view'')%' then 'yes' else 'no' end
       from pg_proc where oid = to_regprocedure('private.changed_modules(timestamp with time zone)')))
) as t(check_no, kind, check_name, expected, actual)
order by check_no;
