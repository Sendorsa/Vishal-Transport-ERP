-- Owner's instruction, 8 Dec 2026: the Adblue profile may ADD Maintenance suppliers / workshops and items (from the bill
-- form's "Add new" or Maintenance → Lists). It still never renames, archives or restores one, and never deletes anything.
-- Tata Adblue keeps no Maintenance access at all.
-- Run ONCE in the Supabase Dashboard → SQL Editor as one script, AFTER 20261206000000_maintenance_adblue_profiles.sql and
-- its read-only check 40-maintenance-adblue-post-apply.sql. It opens its own transaction: any error — or a guard below —
-- changes nothing. NOT YET APPLIED to any project.
--
-- What it changes (mirrors canAddMaintenanceListEntries / canManageMaintenanceLists in the app):
--   The restrictive rule "Maintenance lists: not the AdBlue profiles (add)" is replaced by "Maintenance lists: not Tata
--   Adblue (add)". Adding a list entry is then decided, as for every other role, by the permissive rule "Add maintenance
--   list entries" (private.can('maintenance', 'create')) — which Adblue holds since 20261206000000 — and the audit rule
--   "Maintenance events: written with Maintenance access only" (its CREATED event, required by the
--   maintenance_masters_require_audit trigger). Tata Adblue holds no Maintenance permission, so private.can already
--   refuses it; the new rule keeps it refused even if that changed.
-- Unchanged: "Maintenance lists: not the AdBlue profiles (change)" (no rename / archive / restore for either profile),
-- every permission row, every other policy, function, grant, account and row. Nothing is deleted from any table.
--
-- Rollback: supabase/scripts/17-rollback-maintenance-adblue-list-add.sql (entries Adblue added stay, with their events).

begin;

do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'ops' and tablename = 'maintenance_masters' and policyname = 'Maintenance lists: not Tata Adblue (add)') then
    raise exception 'Adblue list-add stopped: it is already applied. Nothing was changed.';
  end if;
  if not exists (select 1 from core.role_permissions where role::text = 'ADBLUE' and permission = 'maintenance:create')
     or not exists (select 1 from pg_policies where schemaname = 'ops' and tablename = 'maintenance_masters' and policyname = 'Maintenance lists: not the AdBlue profiles (add)') then
    raise exception 'Adblue list-add stopped: apply 20261206000000_maintenance_adblue_profiles.sql first. Nothing was changed.';
  end if;
end $$;

drop policy "Maintenance lists: not the AdBlue profiles (add)" on ops.maintenance_masters;
create policy "Maintenance lists: not Tata Adblue (add)" on ops.maintenance_masters as restrictive for insert to authenticated
  with check (coalesce((select private.erp_role())::text, '') <> 'TATA_ADBLUE');

do $$
begin
  if (select string_agg(policyname || ' [' || cmd || ']', ', ' order by policyname) from pg_policies
      where schemaname = 'ops' and tablename = 'maintenance_masters' and permissive = 'RESTRICTIVE')
     is distinct from 'Maintenance lists: not Tata Adblue (add) [INSERT], Maintenance lists: not the AdBlue profiles (change) [UPDATE]' then
    raise exception 'Adblue list-add check failed: the restrictive list rules are not the reviewed ones. Nothing was changed.';
  end if;
end $$;

commit;
