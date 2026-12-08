-- READ-ONLY. Post-apply check for 20261208000000_maintenance_adblue_list_add.sql (Adblue adds Maintenance suppliers /
-- items, owner 8 Dec 2026). Run AFTER it, in the Supabase SQL Editor of project dqnoducqiootfvkzskhu: every CHECK row OK.
-- One SELECT over the system catalogs; the first line makes the run read-only in PostgreSQL itself.
--
-- Output: check_no | check_name | expected | actual | status (OK / STOP).
set transaction read only;
select check_no, check_name, expected, actual,
       case when actual = expected then 'OK' else 'STOP' end as status
from (values
  (1, 'database', 'postgres', current_database()::text),
  (2, 'restrictive list rules: Tata Adblue adds nothing; neither AdBlue profile renames, archives or restores',
      'Maintenance lists: not Tata Adblue (add) [INSERT], Maintenance lists: not the AdBlue profiles (change) [UPDATE]',
      (select coalesce(string_agg(policyname || ' [' || cmd || ']', ', ' order by policyname), 'missing') from pg_policies
       where schemaname = 'ops' and tablename = 'maintenance_masters' and permissive = 'RESTRICTIVE')),
  (3, 'Maintenance permission rows unchanged (Adblue view / create / edit; Tata Adblue none)',
      'ADBLUE:maintenance:create, ADBLUE:maintenance:edit, ADBLUE:maintenance:view, EMP1:maintenance:*, EMPLOYEE:maintenance:*, OWNER:maintenance:*',
      (select string_agg(role::text || ':' || permission, ', ' order by role::text, permission) from core.role_permissions where permission like 'maintenance%')),
  (4, 'list entries are never deleted (no DELETE rule on ops.maintenance_masters)',
      'none',
      (select coalesce(string_agg(policyname, ', '), 'none') from pg_policies
       where schemaname = 'ops' and tablename = 'maintenance_masters' and cmd in ('DELETE', 'ALL')))
) as t(check_no, check_name, expected, actual)
order by check_no;
