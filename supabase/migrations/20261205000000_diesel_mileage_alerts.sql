-- Diesel → mileage anomaly alerts (owner, 4 Dec 2026). NOT APPLIED — run only with the owner's approval, in the Supabase
-- Dashboard → SQL Editor as one script. It opens its own transaction: any error or guard below changes nothing.
--
-- One table, fuel.diesel_mileage_alerts: a saved fill whose recorded mileage is 1.5 km/L or more above or below its
-- vehicle's expected mileage (the vehicle's rated mileage, else the median of its earlier fills — src/domain/
-- mileage-alerts.ts). The app writes a flag when a fill is created or edited (never refusing the save). Three states
-- (owner, 5 Dec 2026): OPEN = unread; REVIEWED = marked as read but still unresolved (reviewed_at / reviewed_by /
-- reviewed_by_name set here from the verified session); CLEARED = resolved — an edit brought the fill back within
-- ±1.5 km/L, the fill was deleted, or a read flag's reading changed (a new OPEN one replaces it) — resolved_at, keeping
-- who read it. Reading never resolves. At most one unresolved flag per fill. Rows are never deleted (history — only the
-- owner-approved resets 03 / 05 clear them with the fills); a read row only ever becomes CLEARED; a cleared row never
-- changes. Access: the roles that add / edit Diesel (private.can('diesel', 'create' / 'edit') — Dev, Owner,
-- Employee, EMP 1); the AdBlue profiles (Diesel read-only) see nothing. Additive; no existing table or row is touched.

begin;

do $$
begin
  if to_regclass('fuel.diesel_mileage_alerts') is not null then
    raise exception 'Mileage alerts migration stopped: it is already applied. Nothing was changed.';
  end if;
  if to_regprocedure('private.can(text,text)') is null or to_regprocedure('private.current_profile_id()') is null
     or to_regprocedure('private.new_id(text)') is null or to_regprocedure('private.touch_updated_at()') is null then
    raise exception 'Mileage alerts migration stopped: the permission / id helpers are missing. Nothing was changed.';
  end if;
end $$;

create table fuel.diesel_mileage_alerts (
  id text primary key default private.new_id('dma'),
  entry_id text not null, -- no foreign key: the flag outlives a deleted fill as history
  vehicle_id text not null references core.vehicles (id),
  customer_id text references core.customers (id),
  date date not null,
  recorded_kmpl numeric(10, 2) not null check (recorded_kmpl > 0),
  expected_kmpl numeric(10, 2) not null check (expected_kmpl > 0),
  basis text not null check (basis in ('RATED', 'HISTORY')),
  status text not null default 'OPEN' check (status in ('OPEN', 'REVIEWED', 'CLEARED')),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles (id),
  reviewed_by_name text, -- the reader's name as the audit trail shows it (a profile is readable only by its owner)
  resolved_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (abs(recorded_kmpl - expected_kmpl) >= 1.5),
  check (case status when 'OPEN' then reviewed_at is null when 'REVIEWED' then reviewed_at is not null else true end),
  check ((status = 'CLEARED') = (resolved_at is not null))
);
comment on table fuel.diesel_mileage_alerts is 'Diesel fills flagged for a mileage 1.5 km/L or more from the expected: OPEN (unread), REVIEWED (read, unresolved), CLEARED (resolved); never deleted.';
create unique index diesel_mileage_alerts_one_unresolved on fuel.diesel_mileage_alerts (entry_id) where status <> 'CLEARED';
create index diesel_mileage_alerts_vehicle_idx on fuel.diesel_mileage_alerts (vehicle_id) where status <> 'CLEARED';

create function private.diesel_mileage_alert_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    -- Only the owner-approved business resets (03 / 05, typed confirmation) clear them, with the fills and vehicles they
    -- name; signed-in users have no delete grant at all.
    if coalesce(current_setting('vt.confirm_reset', true), '') = '' then
      raise exception 'Mileage alerts are never deleted — they are reviewed or cleared.' using errcode = 'check_violation';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'OPEN' then
      raise exception 'A mileage alert starts open.' using errcode = 'check_violation';
    end if;
    new.reviewed_at := null; new.reviewed_by := null; new.reviewed_by_name := null; new.resolved_at := null;
    return new;
  end if;
  if old.status = 'CLEARED' then
    raise exception 'A cleared mileage alert never changes (it is history).' using errcode = 'check_violation';
  end if;
  if new.id <> old.id or new.entry_id <> old.entry_id or new.vehicle_id <> old.vehicle_id then
    raise exception 'A mileage alert stays with its fill.' using errcode = 'check_violation';
  end if;
  new.created_at := old.created_at;
  if old.status = 'REVIEWED' then
    -- Read: only resolved (CLEARED), its reading and who read it kept.
    if new.status <> 'CLEARED' or (new.date, new.customer_id, new.recorded_kmpl, new.expected_kmpl, new.basis)
       is distinct from (old.date, old.customer_id, old.recorded_kmpl, old.expected_kmpl, old.basis) then
      raise exception 'A mileage alert marked as read is only ever resolved (cleared); it never changes otherwise.' using errcode = 'check_violation';
    end if;
    new.reviewed_at := old.reviewed_at; new.reviewed_by := old.reviewed_by; new.reviewed_by_name := old.reviewed_by_name;
    new.resolved_at := clock_timestamp();
    return new;
  end if;
  -- Unread: its figures follow the fill; marked as read (who and when, from the verified session) or resolved.
  new.reviewed_at := case when new.status = 'REVIEWED' then clock_timestamp() end;
  new.reviewed_by := case when new.status = 'REVIEWED' then private.current_profile_id() end;
  new.reviewed_by_name := case when new.status = 'REVIEWED' then
    (select coalesce(nullif(btrim(p.full_name), ''), p.email) from public.profiles p where p.id = private.current_profile_id()) end;
  new.resolved_at := case when new.status = 'CLEARED' then clock_timestamp() end;
  return new;
end $$;
create trigger diesel_mileage_alerts_guard before insert or update or delete on fuel.diesel_mileage_alerts
  for each row execute function private.diesel_mileage_alert_guard();
create trigger diesel_mileage_alerts_touch before update on fuel.diesel_mileage_alerts for each row execute function private.touch_updated_at();
revoke all on function private.diesel_mileage_alert_guard() from public, anon, authenticated;

revoke all on fuel.diesel_mileage_alerts from public, anon, authenticated;
grant all on fuel.diesel_mileage_alerts to service_role;
grant select, insert, update on fuel.diesel_mileage_alerts to authenticated; -- no delete: history
alter table fuel.diesel_mileage_alerts enable row level security;
create policy "Read mileage alerts" on fuel.diesel_mileage_alerts for select to authenticated
  using ((select private.can('diesel', 'edit')) or (select private.can('diesel', 'create')));
create policy "Flag mileage alerts" on fuel.diesel_mileage_alerts for insert to authenticated
  with check ((select private.can('diesel', 'edit')) or (select private.can('diesel', 'create')));
create policy "Review or clear mileage alerts" on fuel.diesel_mileage_alerts for update to authenticated
  using ((select private.can('diesel', 'edit')) or (select private.can('diesel', 'create')))
  with check ((select private.can('diesel', 'edit')) or (select private.can('diesel', 'create')));

commit;
