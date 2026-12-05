-- DESTRUCTIVE — ROLLBACK of 20261206000000_maintenance_adblue_profiles.sql (Adblue in Maintenance).
-- NOT read-only. Prepared for review — run only on the owner's decision, in the Supabase Dashboard → SQL Editor (role
-- postgres), as one script. One transaction (all or nothing).
--
-- Removes the three permission rows (ADBLUE maintenance:view / create / edit) and the two restrictive list rules — the
-- exact state before the migration. Every bill, item and file Adblue entered stays, with its audit events.
--
-- ORDER: deploy the app version without Adblue Maintenance access first. Run this before 15 (discount) and 14 (Maintenance).

begin;

do $$
begin
  if not exists (select 1 from core.role_permissions where role::text = 'ADBLUE' and permission like 'maintenance%') then
    raise exception 'Adblue Maintenance rollback stopped: 20261206000000 is not applied (or already rolled back). Nothing was changed.';
  end if;
end $$;

delete from core.role_permissions where role::text = 'ADBLUE' and permission in ('maintenance:view', 'maintenance:create', 'maintenance:edit');

drop policy "Maintenance lists: not the AdBlue profiles (add)" on ops.maintenance_masters;
drop policy "Maintenance lists: not the AdBlue profiles (change)" on ops.maintenance_masters;

do $$
begin
  if exists (select 1 from core.role_permissions where role::text in ('TATA_ADBLUE', 'ADBLUE') and permission like 'maintenance%') then
    raise exception 'Adblue Maintenance rollback check failed: rows remain. Nothing was changed.';
  end if;
end $$;

commit;
