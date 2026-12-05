-- Owner's instruction, 6 Dec 2026, corrected 7 Dec 2026: the Adblue profile views, adds and edits Maintenance bills
-- (and adds / views bill files). Tata Adblue gets NO Maintenance access. (Rewritten in place on 7 Dec 2026 before it
-- was applied anywhere — the first draft also granted Tata Adblue.)
-- Run ONCE in the Supabase Dashboard → SQL Editor as one script, AFTER 20261202000100 / 0200 (Maintenance), their
-- read-only check 36-maintenance-post-apply.sql, and 20261205000100 (discount). It opens its own transaction: any error —
-- or a guard below — changes nothing. NOT YET APPLIED to any project.
--
-- What it changes (mirrors MAP.ADBLUE and canManageMaintenanceLists in the app):
--   1. core.role_permissions: ('ADBLUE', 'maintenance:view' / 'maintenance:create' / 'maintenance:edit'). Every
--      Maintenance rule — bills, items, files, the bucket's Storage rules, the Maintenance audit events — already decides
--      through private.can, so this opens them to Adblue only. private.can never gives it `delete` (Owner / Dev only): no
--      bill or file deletion, no cleanup queue. The audit trail stays unreadable to it (it needs `audit`).
--      TATA_ADBLUE gets no row: private.can('maintenance', …) stays false for it, so every Maintenance table, file and
--      event stays closed to it, exactly as before.
--   2. RESTRICTIVE rules on the supplier / item lists: never added to or changed by the AdBlue profiles (they pick
--      existing entries). They only narrow; every other role keeps exactly what it had.
-- Unchanged: the Owner, Dev, the Employee, EMP 1, Tata Adblue, every other policy, function, grant, account and row.
--
-- Rollback: supabase/scripts/16-rollback-maintenance-adblue-profiles.sql (bills Adblue entered stay, with their events).

begin;

do $$
begin
  if to_regclass('ops.maintenance_invoices') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'ops' and table_name = 'maintenance_invoices' and column_name = 'discount_type') then
    raise exception 'Adblue Maintenance access stopped: apply 20261202000100, 20261202000200 and 20261205000100 first. Nothing was changed.';
  end if;
  if exists (select 1 from core.role_permissions where role::text in ('TATA_ADBLUE', 'ADBLUE') and permission like 'maintenance%') then
    raise exception 'Adblue Maintenance access stopped: it is already applied. Nothing was changed.';
  end if;
  if (select string_agg(role::text || ' ' || permission, ', ' order by role::text, permission) from core.role_permissions where permission like 'maintenance%')
     is distinct from 'EMP1 maintenance:*, EMPLOYEE maintenance:*, OWNER maintenance:*' then
    raise exception 'Adblue Maintenance access stopped: the Maintenance permission rows are not the reviewed ones. Nothing was changed.';
  end if;
end $$;

/* ------------------------------------------------------------------ 1. the permission rows (Adblue only) */

insert into core.role_permissions (role, permission) values
  ('ADBLUE'::public.erp_role, 'maintenance:view'), ('ADBLUE'::public.erp_role, 'maintenance:create'), ('ADBLUE'::public.erp_role, 'maintenance:edit');

/* ------------------------------------------------------------------ 2. the supplier / item lists: not the AdBlue profiles */

create policy "Maintenance lists: not the AdBlue profiles (add)" on ops.maintenance_masters as restrictive for insert to authenticated
  with check (coalesce((select private.erp_role())::text, '') not in ('TATA_ADBLUE', 'ADBLUE'));
create policy "Maintenance lists: not the AdBlue profiles (change)" on ops.maintenance_masters as restrictive for update to authenticated
  using (coalesce((select private.erp_role())::text, '') not in ('TATA_ADBLUE', 'ADBLUE'))
  with check (coalesce((select private.erp_role())::text, '') not in ('TATA_ADBLUE', 'ADBLUE'));

do $$
begin
  if (select string_agg(role::text || ' ' || permission, ', ' order by role::text, permission) from core.role_permissions where permission like 'maintenance%')
     is distinct from 'ADBLUE maintenance:create, ADBLUE maintenance:edit, ADBLUE maintenance:view, EMP1 maintenance:*, EMPLOYEE maintenance:*, OWNER maintenance:*' then
    raise exception 'Adblue Maintenance access check failed: the Maintenance permission rows are not the reviewed ones. Nothing was changed.';
  end if;
end $$;

commit;
