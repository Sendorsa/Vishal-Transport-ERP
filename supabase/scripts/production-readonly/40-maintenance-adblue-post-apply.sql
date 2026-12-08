-- READ-ONLY. Post-apply check for 20261206000000_maintenance_adblue_profiles.sql (Adblue in Maintenance, owner 6 Dec
-- 2026; Tata Adblue none, owner 7 Dec 2026). Run AFTER it, in the Supabase SQL Editor of project dqnoducqiootfvkzskhu:
-- every CHECK row OK. One SELECT over the system catalogs; the first line makes the run read-only in PostgreSQL itself.
-- (36-maintenance-post-apply.sql describes the state right after 20261202000100 / 0200: run it before this migration —
-- afterwards its checks 3, 7 and 18 show this migration's rows and rules, as expected. Still OK after 20261208000000.)
--
-- Output: check_no | check_name | expected | actual | status (OK / STOP).
set transaction read only;
select check_no, check_name, expected, actual,
       case when actual = expected then 'OK' else 'STOP' end as status
from (values
  (1, 'database', 'postgres', current_database()::text),
  (2, 'Maintenance permission rows: Owner, Employee, EMP 1 (maintenance:*); Adblue view / create / edit — never delete or *',
      'ADBLUE:maintenance:create, ADBLUE:maintenance:edit, ADBLUE:maintenance:view, EMP1:maintenance:*, EMPLOYEE:maintenance:*, OWNER:maintenance:*',
      (select string_agg(role::text || ':' || permission, ', ' order by role::text, permission) from core.role_permissions where permission like 'maintenance%')),
  (3, 'Tata Adblue: no Maintenance row, no * (Maintenance closed to it)',
      'none',
      (select coalesce(string_agg(permission, ', ' order by permission), 'none') from core.role_permissions
       where role::text = 'TATA_ADBLUE' and (permission like 'maintenance%' or permission = '*'))),
  (4, 'the AdBlue profiles hold no * and no delete anywhere',
      'none',
      (select coalesce(string_agg(role::text || ':' || permission, ', ' order by role::text, permission), 'none') from core.role_permissions
       where role::text in ('TATA_ADBLUE', 'ADBLUE') and (permission = '*' or permission like '%:delete' or (permission like '%:*' and permission <> 'adblue:*')))),
  -- After 20261208000000 (Adblue adds list entries, owner 8 Dec 2026) the add rule is Tata Adblue's only: both forms pass.
  (5, 'restrictive list rules: never the AdBlue profiles (add, change) — or, after 20261208000000, Tata Adblue (add)',
      'reviewed',
      (select case when x in ('Maintenance lists: not the AdBlue profiles (add) [INSERT], Maintenance lists: not the AdBlue profiles (change) [UPDATE]',
                              'Maintenance lists: not Tata Adblue (add) [INSERT], Maintenance lists: not the AdBlue profiles (change) [UPDATE]') then 'reviewed' else x end
       from (select coalesce(string_agg(policyname || ' [' || cmd || ']', ', ' order by policyname), 'missing') x from pg_policies
             where schemaname = 'ops' and tablename = 'maintenance_masters' and permissive = 'RESTRICTIVE') r)),
  (6, 'delete rules of bills and files unchanged (Owner / Dev only)',
      'maintenance_attachments: Delete maintenance attachments, maintenance_invoices: Delete maintenance invoices',
      (select string_agg(tablename || ': ' || policyname, ', ' order by tablename) from pg_policies
       where schemaname = 'ops' and tablename in ('maintenance_invoices', 'maintenance_attachments') and cmd in ('DELETE', 'ALL')))
) as t(check_no, check_name, expected, actual)
order by check_no;
