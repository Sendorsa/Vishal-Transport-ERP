-- DESTRUCTIVE — ROLLBACK of 20261208000000_maintenance_adblue_list_add.sql (Adblue adds Maintenance suppliers / items).
-- NOT read-only. Prepared for review — run only on the owner's decision, in the Supabase Dashboard → SQL Editor (role
-- postgres), as one script. One transaction (all or nothing).
--
-- Puts back "Maintenance lists: not the AdBlue profiles (add)" in place of "Maintenance lists: not Tata Adblue (add)" —
-- the exact state before the migration. Every supplier / item Adblue added stays, with its audit events.
--
-- ORDER: deploy the app version without Adblue list-add first. Run this before 16 (Adblue in Maintenance).

begin;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'ops' and tablename = 'maintenance_masters' and policyname = 'Maintenance lists: not Tata Adblue (add)') then
    raise exception 'Adblue list-add rollback stopped: 20261208000000 is not applied (or already rolled back). Nothing was changed.';
  end if;
end $$;

drop policy "Maintenance lists: not Tata Adblue (add)" on ops.maintenance_masters;
create policy "Maintenance lists: not the AdBlue profiles (add)" on ops.maintenance_masters as restrictive for insert to authenticated
  with check (coalesce((select private.erp_role())::text, '') not in ('TATA_ADBLUE', 'ADBLUE'));

commit;
