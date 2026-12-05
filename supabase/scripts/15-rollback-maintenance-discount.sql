-- DESTRUCTIVE — ROLLBACK of 20261205000100_maintenance_discount.sql (Maintenance invoice discount). NOT read-only.
-- Prepared for review — run only on the owner's decision, in the Supabase Dashboard → SQL Editor (role postgres), as
-- one script. One transaction (all or nothing).
--
-- Removes final_amount, the three discount columns and their check, and puts private.maintenance_edit_reason back to its
-- 20261202000100 definition — the exact state before the migration (total_amount was never touched). Refused (nothing
-- changed) while any invoice has a discount — its total would change.
--
-- ORDER: deploy the app version without discounts first. Run this before 14 (the Maintenance rollback).

begin;

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'ops' and table_name = 'maintenance_invoices' and column_name = 'discount_type') then
    raise exception 'Maintenance discount rollback stopped: 20261205000100 is not applied (or already rolled back). Nothing was changed.';
  end if;
  if exists (select 1 from ops.maintenance_invoices where discount_type is not null or discount_amount <> 0) then
    raise exception 'Maintenance discount rollback stopped: some invoices have a discount. Nothing was changed.';
  end if;
end $$;

alter table ops.maintenance_invoices drop constraint maintenance_invoices_discount_ok;
alter table ops.maintenance_invoices drop column final_amount;
alter table ops.maintenance_invoices drop column discount_type, drop column discount_value, drop column discount_amount;

create or replace function private.maintenance_edit_reason() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  money_cols constant text[] := array['date', 'vehicle_id', 'customer_id', 'office', 'supplier_id', 'invoice_no', 'service_km', 'tax_type', 'tax_rate', 'base_amount'];
  inv text;
  need text;
begin
  if tg_table_name = 'maintenance_invoices' then
    inv := coalesce(n, o) ->> 'id';
    if tg_op = 'INSERT' then
      return null;
    end if;
    if tg_op = 'DELETE' then
      need := 'DELETED';
    elsif exists (select 1 from unnest(money_cols) c where (o -> c) is distinct from (n -> c)) then
      need := 'UPDATED';
    else
      return null;
    end if;
  else
    inv := coalesce(n, o) ->> 'invoice_id';
    if tg_op = 'UPDATE' and o = n then
      return null;
    end if;
    need := 'UPDATED';
  end if;
  if need <> 'DELETED' and exists (select 1 from audit.events e where e.txid = txid_current() and e.record_id = inv and e.action in ('CREATED', 'DELETED')) then
    return null;
  end if;
  if not exists (
    select 1 from audit.events e
    where e.txid = txid_current() and e.record_id = inv and e.action::text = need and length(btrim(coalesce(e.reason, ''))) >= 3
  ) then
    raise exception 'Maintenance invoice %: a reason (at least 3 characters) is required on its % event.', inv, need
      using errcode = 'check_violation';
  end if;
  return null;
end $$;

commit;
