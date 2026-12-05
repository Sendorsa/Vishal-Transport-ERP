-- Vehicle Service → Maintenance: invoice discount (owner, 5 Dec 2026). NOT APPLIED — run only with the owner's approval, in
-- the Supabase Dashboard → SQL Editor as one script, AFTER 20261202000100 / 0200 (Maintenance) and their read-only check
-- 36-maintenance-post-apply.sql (its function fingerprint is of those two migrations: run it before this one). It opens
-- its own transaction: any error or guard below changes nothing.
--
-- The discount is taken off AFTER GST (owner's decision): GST stays on the full Σ of the items (base_amount, unchanged);
--   PERCENT  discount_amount = round(base_amount × discount_value / 100, 2)   (discount_value ≤ 100)
--   AMOUNT   discount_amount = discount_value
--   none     discount_type null, discount_value 0, discount_amount 0  (every existing invoice)
--   total_amount (unchanged) = base_amount + GST — the total before any discount
--   final_amount (new, generated) = total_amount − discount_amount — the invoice total, never below 0.
-- Additive only — nothing is dropped or rewritten: three columns with defaults (no existing row changes), one generated
-- column (= total_amount for every existing invoice: their discount is 0), one check, and the edit-reason rule extended
-- to the discount (an edit of it needs a reason, as any money edit). Rollback: scripts/15-rollback-maintenance-discount.sql
-- (only while no invoice has a discount) — restores the exact state before this migration.

begin;

do $$
begin
  if to_regclass('ops.maintenance_invoices') is null then
    raise exception 'Maintenance discount migration stopped: the Maintenance tables (20261202000100) are not applied. Nothing was changed.';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'ops' and table_name = 'maintenance_invoices' and column_name = 'discount_type') then
    raise exception 'Maintenance discount migration stopped: it is already applied. Nothing was changed.';
  end if;
end $$;

alter table ops.maintenance_invoices
  add column discount_type text check (discount_type in ('PERCENT', 'AMOUNT')),
  -- as entered: % or ₹, at most 2 decimals — refused, never rounded
  add column discount_value numeric not null default 0 check (discount_value >= 0 and discount_value <= 9999999999.99 and discount_value = round(discount_value, 2)),
  add column discount_amount numeric(14, 2) not null default 0 check (discount_amount >= 0);

alter table ops.maintenance_invoices
  add column final_amount numeric(14, 2) generated always as (base_amount + round(base_amount * tax_rate / 100, 2) - discount_amount) stored;

alter table ops.maintenance_invoices add constraint maintenance_invoices_discount_ok check (
  case discount_type
    when 'PERCENT' then discount_value > 0 and discount_value <= 100 and discount_amount = round(base_amount * discount_value / 100, 2)
    when 'AMOUNT' then discount_value > 0 and discount_amount = discount_value
    else discount_value = 0 and discount_amount = 0
  end
  and discount_amount <= base_amount + round(base_amount * tax_rate / 100, 2)
);
comment on column ops.maintenance_invoices.discount_amount is 'Discount taken off after GST (owner, 5 Dec 2026): PERCENT = % of base_amount, AMOUNT = ₹.';
comment on column ops.maintenance_invoices.final_amount is 'The invoice total: base + GST (total_amount) − discount_amount.';

-- The edit-reason rule (20261202000100), with the discount among the money columns.
create or replace function private.maintenance_edit_reason() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  money_cols constant text[] := array['date', 'vehicle_id', 'customer_id', 'office', 'supplier_id', 'invoice_no', 'service_km', 'tax_type', 'tax_rate', 'base_amount', 'discount_type', 'discount_value', 'discount_amount'];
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
revoke all on function private.maintenance_edit_reason() from public, anon, authenticated;

commit;
