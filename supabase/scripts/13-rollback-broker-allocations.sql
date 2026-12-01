-- DESTRUCTIVE — ROLLBACK of 20261202000000_broker_allocations.sql (Broker Charges credit management). NOT read-only.
-- Prepared for review — run only on the owner's decision, in the Supabase Dashboard → SQL Editor (role postgres), as
-- one script. One transaction (all or nothing).
--
-- Removes expense.broker_allocations, the bills' settlement column and the allocation guards, and puts
-- private.broker_ledger_guard back to its 20261128000000 definition ("a broker is never paid more than billed").
-- Refused (nothing changed) while any allocation exists, any bill states a Payment Mode, or any broker is paid more than
-- billed — those records would lose their meaning or block every later write of that broker.
--
-- ORDER: deploy the app version without broker allocations first. Run this before 12, 11, 10 and 08.

begin;

do $$
begin
  if to_regclass('expense.broker_allocations') is null then
    raise exception 'Broker allocation rollback stopped: 20261202000000 is not applied (or already rolled back). Nothing was changed.';
  end if;
  if exists (select 1 from expense.broker_allocations) or exists (select 1 from expense.entries where settlement is not null) then
    raise exception 'Broker allocation rollback stopped: allocations or bills with a Payment Mode exist. Nothing was changed.';
  end if;
  if exists (
    select 1 from expense.entries where section = 'BROKER' group by broker_key
    having sum(case when entry_type = 'PAYMENT' then -paid_amount else amount - paid_amount end) < -0.005
  ) then
    raise exception 'Broker allocation rollback stopped: a broker is paid more than billed (an advance). Nothing was changed.';
  end if;
end $$;

drop table expense.broker_allocations;
drop function private.broker_allocation_guard();
drop function private.broker_allocation_lock_guard();
drop function private.check_broker_allocations(text);
alter table expense.entries drop constraint entries_settlement_bills;
alter table expense.entries drop column settlement;

-- 20261129000100's EMP 1 event list, unchanged.
create or replace function private.expense_event_ok(p_record_type text) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.erp_role() is distinct from 'EMP1'
    or p_record_type in ('Road tax', 'Fitness', 'Fine', 'Broker charge', 'Broker payment', 'Broker opening balance', 'Broker')
$$;

-- 20261128000000's guard, unchanged.
create or replace function private.broker_ledger_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text;
  r record;
  bal numeric := 0;
begin
  foreach k in array array_remove(array[
    case when tg_op <> 'INSERT' and old.section = 'BROKER' then old.broker_key end,
    case when tg_op <> 'DELETE' and new.section = 'BROKER' then new.broker_key end], null)
  loop
    perform pg_advisory_xact_lock(hashtext('vishal-erp:expense-broker:' || k));
    bal := 0;
    for r in
      select e.date, e.entry_type, e.amount, e.paid_amount from expense.entries e
      where e.section = 'BROKER' and e.broker_key = k
      order by e.date, case e.entry_type when 'BROUGHT_FORWARD' then 0 when 'CHARGE' then 1 else 2 end, e.created_at, e.id collate "C"
    loop
      bal := bal + case when r.entry_type = 'PAYMENT' then -r.paid_amount else r.amount - r.paid_amount end;
      if bal < -0.005 then
        raise exception 'This would leave the broker paid ₹% more than billed on %. Nothing was saved.', to_char(-bal, 'FM999999999990.00'), to_char(r.date, 'DD-MM-YYYY')
          using errcode = 'P0001';
      end if;
    end loop;
  end loop;
  return null;
end $$;

commit;
