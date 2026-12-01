-- Broker Charges — credit management (owner, 2 Dec 2026). Written and tested offline only: NOT applied to Production.
-- Requires the Expense schema (20261128000000) and the EMP 1 profile (20261129000100: private.expense_section_ok).
-- Supersedes 27 Nov 2026's "a broker is never paid more than billed": an excess is now an advance with the broker.
--
--   1. expense.entries.settlement — a bill's Payment Mode: SPOT (paid on the spot) / CREDIT (pay later); null on bills
--      recorded before (not stated — never assumed).
--   2. expense.broker_allocations — part of a payment settling one bill or the broker's opening balance. Its own row: a
--      payment or bill is never changed by allocating. Audited, month-locked (Expense section lock + Monthly Sheet Lock),
--      RLS as Broker Charges (EMP 1 too); delete = the Owner and Dev (with their payment).
--   3. private.expense_event_ok — EMP 1 sees the allocation events of Broker Charges (record type 'Broker allocation').
--   4. private.broker_ledger_guard — no longer "never overpaid"; now (with the allocations' own guard) every allocation
--      links a payment and a bill of the same broker, a bill is never settled beyond what it owes and a payment never
--      allocated beyond what it paid. At COMMIT under the same per-broker advisory lock.
-- Rollback: scripts/13-rollback-broker-allocations.sql (only while no allocation exists).

begin;

do $$
begin
  if to_regclass('expense.entries') is null or to_regprocedure('private.expense_section_ok(text)') is null then
    raise exception 'Apply 20261128000000_expense_schema.sql and 20261129000100_emp1_profile.sql first. Nothing was changed.';
  end if;
  if to_regclass('expense.broker_allocations') is not null then
    raise exception 'Broker allocations already exist (this migration was applied). Nothing was changed.';
  end if;
end $$;

/* ------------------------------------------------------------------ 1. a bill's Payment Mode */

alter table expense.entries add column settlement text check (settlement in ('SPOT', 'CREDIT'));
alter table expense.entries add constraint entries_settlement_bills check (settlement is null or (section = 'BROKER' and entry_type = 'CHARGE'));
comment on column expense.entries.settlement is 'Broker bill Payment Mode: SPOT = paid on the spot (saved with its payment and allocation), CREDIT = pay later; null = recorded before 2 Dec 2026.';

/* ------------------------------------------------------------------ 2. allocations */

create table expense.broker_allocations (
  id text primary key default private.new_id('bal'),
  payment_id text not null references expense.entries (id),
  bill_id text not null references expense.entries (id),
  amount numeric(14, 2) not null check (amount > 0),
  date date not null,
  request_id text unique,
  created_by uuid references public.profiles (id) default private.current_profile_id(),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create index broker_allocations_payment_idx on expense.broker_allocations (payment_id);
create index broker_allocations_bill_idx on expense.broker_allocations (bill_id);
comment on table expense.broker_allocations is 'Broker Charges: part of a payment settling a bill / opening balance of the same broker. Never changes the payment or the bill.';

/* ------------------------------------------------------------------ 3. one check for a broker's allocations */

-- = assertBrokerAllocations / brokerAllocationProblem in src (lib/api/index.ts, domain/expenses.ts).
create function private.check_broker_allocations(k text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from expense.broker_allocations a
    join expense.entries p on p.id = a.payment_id
    join expense.entries b on b.id = a.bill_id
    where (p.broker_key = k or b.broker_key = k)
      and (p.section <> 'BROKER' or b.section <> 'BROKER' or p.entry_type <> 'PAYMENT' or b.entry_type not in ('CHARGE', 'BROUGHT_FORWARD') or p.broker_key <> b.broker_key)
  ) then
    raise exception 'A bill and the payment settling it stay with the same broker. Nothing was saved.' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from expense.entries b join expense.broker_allocations a on a.bill_id = b.id
    where b.section = 'BROKER' and b.broker_key = k
    group by b.id, b.amount, b.paid_amount having b.amount - b.paid_amount - sum(a.amount) < 0
  ) then
    raise exception 'A bill can''t be settled beyond what it owes. Nothing was saved.' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from expense.entries p join expense.broker_allocations a on a.payment_id = p.id
    where p.section = 'BROKER' and p.broker_key = k
    group by p.id, p.paid_amount having p.paid_amount - sum(a.amount) < 0
  ) then
    raise exception 'A payment can''t be allocated beyond what it paid. Nothing was saved.' using errcode = 'P0001';
  end if;
end $$;

-- The entries' broker guard (same trigger, deferred): the allocation check replaces "never overpaid".
create or replace function private.broker_ledger_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text;
begin
  foreach k in array array_remove(array[
    case when tg_op <> 'INSERT' and old.section = 'BROKER' then old.broker_key end,
    case when tg_op <> 'DELETE' and new.section = 'BROKER' then new.broker_key end], null)
  loop
    perform pg_advisory_xact_lock(hashtext('vishal-erp:expense-broker:' || k));
    perform private.check_broker_allocations(k);
  end loop;
  return null;
end $$;

-- The allocations' guard: the brokers of the payment and bill it links, under the same per-broker lock.
create function private.broker_allocation_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  k text;
begin
  foreach k in array array(
    select distinct e.broker_key from expense.entries e
    where e.id in (
      case when tg_op <> 'INSERT' then old.payment_id end, case when tg_op <> 'INSERT' then old.bill_id end,
      case when tg_op <> 'DELETE' then new.payment_id end, case when tg_op <> 'DELETE' then new.bill_id end))
  loop
    perform pg_advisory_xact_lock(hashtext('vishal-erp:expense-broker:' || k));
    perform private.check_broker_allocations(k);
  end loop;
  return null;
end $$;

-- The Broker Charges section-month lock on every allocation write, for every session (as expense_month_lock_guard).
create function private.broker_allocation_lock_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  lock table expense.month_locks in share mode;
  if tg_op in ('UPDATE', 'DELETE') and not private.expense_month_open('BROKER', old.date) then
    raise exception '%', private.expense_lock_message('BROKER', old.date) using errcode = 'P0001';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and not private.expense_month_open('BROKER', new.date) then
    raise exception '%', private.expense_lock_message('BROKER', new.date) using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create trigger broker_allocations_touch before update on expense.broker_allocations for each row execute function private.touch_updated_at();
create trigger broker_allocations_month_lock before insert or update or delete on expense.broker_allocations for each row execute function private.broker_allocation_lock_guard();
create constraint trigger broker_allocations_require_audit after insert or update or delete on expense.broker_allocations
  deferrable initially deferred for each row execute function private.require_parent_audit_event('id');
create constraint trigger broker_allocations_guard after insert or update or delete on expense.broker_allocations
  deferrable initially deferred for each row execute function private.broker_allocation_guard();

/* ------------------------------------------------------------------ 4. EMP 1 sees allocation events (as Broker Charges') */

create or replace function private.expense_event_ok(p_record_type text) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.erp_role() is distinct from 'EMP1'
    or p_record_type in ('Road tax', 'Fitness', 'Fine', 'Broker charge', 'Broker payment', 'Broker opening balance', 'Broker', 'Broker allocation')
$$;

/* ------------------------------------------------------------------ 5. grants and RLS (as Broker Charges entries) */

revoke all on expense.broker_allocations from public, anon, authenticated;
grant select, insert, delete on expense.broker_allocations to authenticated;
grant all on expense.broker_allocations to service_role;
alter table expense.broker_allocations enable row level security;

create policy "Read broker allocations" on expense.broker_allocations for select to authenticated
  using ((select private.can('expenses', 'view')) and private.expense_section_ok('BROKER'));
create policy "Add broker allocations" on expense.broker_allocations for insert to authenticated
  with check ((select private.can('expenses', 'create')) and private.expense_section_ok('BROKER')
    and private.expense_month_open('BROKER', date) and private.month_open(date)
    and exists (select 1 from expense.entries p where p.id = payment_id) and exists (select 1 from expense.entries b where b.id = bill_id));
create policy "Remove broker allocations" on expense.broker_allocations for delete to authenticated
  using ((select private.can('expenses', 'delete')) and private.expense_section_ok('BROKER') and private.expense_month_open('BROKER', date) and private.month_open(date));

revoke all on function private.check_broker_allocations(text), private.broker_allocation_guard(), private.broker_allocation_lock_guard() from public, anon;

commit;
