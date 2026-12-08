-- READ-ONLY. Deeper verification after 20261208000000_maintenance_adblue_list_add.sql (Adblue adds Maintenance suppliers /
-- items, owner 8 Dec 2026), next to 42. Run in the Supabase SQL Editor of project dqnoducqiootfvkzskhu: every CHECK row
-- OK (INFO rows are figures to read, not checks). One SELECT; the first line makes the run read-only in PostgreSQL itself.
--
-- Checks 3–6 work out each role's Maintenance access from core.role_permissions with private.can's own rule, and only
-- after checks 2–4 confirm that private.can and every rule on the supplier / item lists are the reviewed ones.
-- Check 9 proves the migration wrote no row: the new rule's catalog row carries the migration's transaction id (xmin),
-- and no row of any table the editor can read carries it.
--
-- Output: check_no | check_name | expected | actual | status (OK / STOP / INFO).
set transaction read only;
with
mig as (  -- the migration's transaction: the one that created the new rule
  select p.xmin::text as x from pg_policy p
  where p.polrelid = to_regclass('ops.maintenance_masters') and p.polname = 'Maintenance lists: not Tata Adblue (add)'),
pol as (
  select policyname, cmd, permissive, coalesce(qual, '') as q, coalesce(with_check, '') as w from pg_policies
  where schemaname = 'ops' and tablename = 'maintenance_masters'),
roles as (select unnest(enum_range(null::public.erp_role))::text as r),
acc as (  -- private.can's rule (migration 20261116000000), per role and action
  select r, a,
         (a <> 'delete' or r in ('OWNER', 'DEV'))
         and exists (select 1 from core.role_permissions rp where rp.role::text = r
                     and rp.permission in ('*', 'maintenance:*', 'maintenance:' || a)) as ok
  from roles cross join unnest(array['view', 'create', 'edit', 'delete']) as a),
matrix as (
  select r,
    nullif(concat_ws(', ',
      case when bool_or(ok) filter (where a = 'view') then 'view' end,
      case when bool_or(ok) filter (where a = 'create') and r <> 'TATA_ADBLUE' then 'add' end,
      case when bool_or(ok) filter (where a = 'edit') and r not in ('TATA_ADBLUE', 'ADBLUE') then 'rename/archive/restore' end), '') as lists,
    nullif(concat_ws(', ',
      case when bool_or(ok) filter (where a = 'view') then 'view' end,
      case when bool_or(ok) filter (where a = 'create') then 'add' end,
      case when bool_or(ok) filter (where a = 'edit') then 'edit' end,
      case when bool_or(ok) filter (where a = 'delete') then 'delete' end), '') as bills
  from acc group by r),
written as (  -- rows of every readable table written by the migration's transaction
  select n.nspname || '.' || c.relname as t,
         substring(query_to_xml(format('select count(*) as c from %I.%I where xmin = %L::xid', n.nspname, c.relname, (select x from mig)),
                                false, true, '')::text from '<c>(\d+)</c>')::bigint as c
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
    and has_table_privilege(c.oid, 'SELECT') and exists (select 1 from mig))
select check_no, check_name, expected, actual,
       case when expected = 'info' then 'INFO' when actual = expected then 'OK' else 'STOP' end as status
from (values
  (1, 'database', 'postgres', current_database()::text),
  (2, 'private.can is the reviewed rule (delete: Owner / Dev only; Dev-only resources; role_permissions)',
      'yes',
      (select case when count(*) = 1 and bool_and(p.prosrc like '%(resource not in (''accounts'', ''system'') or private.erp_role() = ''DEV'')%'
                    and p.prosrc like '%(action <> ''delete'' or coalesce(private.erp_role() in (''OWNER'', ''DEV''), false))%'
                    and p.prosrc like '%rp.role = private.erp_role() and rp.permission in (''*'', resource || '':*'', resource || '':'' || action)%')
              then 'yes' else 'no' end
       from pg_proc p where p.oid = to_regprocedure('private.can(text,text)'))),
  (3, 'every rule on the supplier / item lists (no DELETE rule: list entries are never deleted)',
      'Add maintenance list entries [INSERT PERMISSIVE], Edit maintenance list entries [UPDATE PERMISSIVE], Maintenance lists: not Tata Adblue (add) [INSERT RESTRICTIVE], Maintenance lists: not the AdBlue profiles (change) [UPDATE RESTRICTIVE], Read maintenance lists [SELECT PERMISSIVE]',
      (select string_agg(policyname || ' [' || cmd || ' ' || permissive || ']', ', ' order by policyname) from pol)),
  (4, 'their conditions: read = view, add = create, change = edit; Tata Adblue never adds; neither AdBlue profile changes',
      'Add maintenance list entries, Edit maintenance list entries, Maintenance lists: not Tata Adblue (add), Maintenance lists: not the AdBlue profiles (change), Read maintenance lists',
      (select string_agg(policyname, ', ' order by policyname) from pol where
         (policyname = 'Read maintenance lists' and q like '%private.can(''maintenance''::text, ''view''::text)%' and w = '')
      or (policyname = 'Add maintenance list entries' and w like '%private.can(''maintenance''::text, ''create''::text)%' and q = '')
      or (policyname = 'Edit maintenance list entries' and q like '%private.can(''maintenance''::text, ''edit''::text)%' and w like '%private.can(''maintenance''::text, ''edit''::text)%')
      or (policyname = 'Maintenance lists: not Tata Adblue (add)' and w like '%<> ''TATA_ADBLUE''::text%' and w not like '%''ADBLUE''%' and q = '')
      or (policyname = 'Maintenance lists: not the AdBlue profiles (change)'
          and q like '%''TATA_ADBLUE''::text%' and q like '%''ADBLUE''::text%'
          and w like '%''TATA_ADBLUE''::text%' and w like '%''ADBLUE''::text%'))),
  (5, 'row-level security is on for the supplier / item lists',
      'true', (select relrowsecurity::text from pg_class where oid = to_regclass('ops.maintenance_masters'))),
  (6, 'Maintenance suppliers / items per role',
      'ADBLUE: view, add | DEV: view, add, rename/archive/restore | EMP1: view, add, rename/archive/restore | EMPLOYEE: view, add, rename/archive/restore | OWNER: view, add, rename/archive/restore | TATA_ADBLUE: none',
      (select string_agg(r || ': ' || coalesce(lists, 'none'), ' | ' order by r) from matrix)),
  (7, 'Maintenance bills per role (unchanged by this migration)',
      'ADBLUE: view, add, edit | DEV: view, add, edit, delete | EMP1: view, add, edit | EMPLOYEE: view, add, edit | OWNER: view, add, edit, delete | TATA_ADBLUE: none',
      (select string_agg(r || ': ' || coalesce(bills, 'none'), ' | ' order by r) from matrix)),
  (8, 'Tata Adblue: no Maintenance permission row and no * (every Maintenance table, file and event rule uses private.can)',
      'none',
      (select coalesce(string_agg(permission, ', '), 'none') from core.role_permissions
       where role::text = 'TATA_ADBLUE' and (permission like 'maintenance%' or permission = '*'))),
  (9, 'rows written by the migration''s transaction, across every table (none: it changed rules only)',
      'none',
      (select coalesce(string_agg(t || ' (' || c || ')', ', ' order by t) filter (where c > 0), 'none') from written)),
  (10, 'tables scanned for check 9 (all the editor can read)', 'info',
      (select count(*)::text || ' tables' from written)),
  (11, 'rules created in the migration''s transaction (only the new one: the "(change)" rule and every other rule are older)',
      'Maintenance lists: not Tata Adblue (add)',
      (select string_agg(polname, ', ') from pg_policy where xmin::text = (select x from mig))),
  (12, 'Maintenance data now (to compare with the app)', 'info',
      (select format('suppliers %s (%s active), items %s (%s active), bills %s, bill lines %s, files %s',
         count(*) filter (where kind = 'SUPPLIER'), count(*) filter (where kind = 'SUPPLIER' and status = 'ACTIVE'),
         count(*) filter (where kind = 'ITEM'), count(*) filter (where kind = 'ITEM' and status = 'ACTIVE'),
         (select count(*) from ops.maintenance_invoices), (select count(*) from ops.maintenance_invoice_items),
         (select count(*) from ops.maintenance_attachments))
       from ops.maintenance_masters))
) as t(check_no, check_name, expected, actual)
order by check_no;
