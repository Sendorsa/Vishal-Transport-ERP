-- READ-ONLY. Maintenance company check — every vehicle's assignment state (review, 3 Dec 2026; rewritten 3 Dec 2026 so
-- it always returns rows). Run in the Supabase SQL Editor of project dqnoducqiootfvkzskhu, before and after
-- 20261202000100_maintenance_schema.sql. ONE statement — a single SELECT (no write, no DDL, no session setting) — so the
-- SQL Editor shows its result directly.
--
-- How a vehicle's customer on a date is resolved:
--   the app (src/lib/api/index.ts periodsOf): from the vehicle's rows in core.vehicle_assignments when it has ANY;
--     otherwise inferred (src/domain/assignments.ts inferAssignments) from the vehicle record (assigned_customer_id) and
--     the customers stamped on its diesel / AdBlue entries;
--   the Maintenance company check (maintenance_invoice_company): the same rule — vehicles WITH rows are checked against
--     them; vehicles WITHOUT rows are left to the app.
--
-- Output — ALWAYS at least one row:
--   row 1: status SUMMARY — how many vehicles, how many OK, and how many have each finding (all 0 is a real "no issue";
--          "0 vehicles" means core.vehicles is empty on this database).
--   then ONE ROW PER VEHICLE, findings first, then OK. `status` lists every finding of that vehicle (or OK):
--     NO_HISTORY           no assignment row at all — the app infers the customer; a Maintenance invoice for it is not
--                          checked by the database (see cached_customer and fuel_entry_customers)
--     CACHE_MISMATCH       assigned_customer_id (the cached current customer) differs from the open assignment's customer
--     NO_OPEN_PERIOD       assignment rows exist, none is open, yet assigned_customer_id is set
--     HISTORY_GAP          days between two assignment periods: on those dates the vehicle has no customer (→ Office)
--     FUEL_OUTSIDE_HISTORY diesel / AdBlue entries dated where no assignment period covers the date
--     FUEL_STAMP_MISMATCH  diesel / AdBlue entries whose stamped customer differs from the assignment covering their date
--   Only NO_HISTORY changes how a Maintenance invoice is checked; the others show where the stored history and the
--   cached / stamped customers disagree (reports re-resolve from the assignment rows, as Maintenance does).
-- Columns: status | vehicle_id | reg_no | vehicle_status | cached_customer | open_assignment | assignment_periods |
--          first_start | last_end | gap_count | fuel_entries | fuel_outside_history | fuel_stamp_mismatch |
--          fuel_entry_customers | detail
select status, vehicle_id, reg_no, vehicle_status, cached_customer, open_assignment, assignment_periods, first_start, last_end,
       gap_count, fuel_entries, fuel_outside_history, fuel_stamp_mismatch, fuel_entry_customers, detail
from (
  with
  cust as (select c.id, c.short_name || ' (' || c.id || ')' as label from core.customers c),
  hist as (
    select va.vehicle_id, count(*) as periods, min(va.start_date) as first_start,
           max(va.end_date) as last_end, count(*) filter (where va.end_date is null) as open_periods
    from core.vehicle_assignments va group by va.vehicle_id
  ),
  open_a as (select va.vehicle_id, va.customer_id, va.start_date from core.vehicle_assignments va where va.end_date is null),
  gaps as (
    select g.vehicle_id, count(*) as gap_count
    from (select va.vehicle_id, va.end_date, lead(va.start_date) over (partition by va.vehicle_id order by va.start_date) as next_start
          from core.vehicle_assignments va) g
    where g.end_date is not null and g.next_start is not null and g.next_start > g.end_date + 1
    group by g.vehicle_id
  ),
  fuel as (
    select d.vehicle_id, d.date, d.customer_id from fuel.diesel_entries d
    union all
    select a.vehicle_id, a.date, a.customer_id from fuel.adblue_entries a
  ),
  fuel_v as (
    select f.vehicle_id, count(*) as entries,
           count(*) filter (where h.vehicle_id is not null and cov.found is null) as outside_history,
           count(*) filter (where h.vehicle_id is not null and cov.found and f.customer_id is distinct from cov.customer_id) as stamp_mismatch,
           string_agg(distinct f.customer_id, ', ' order by f.customer_id) filter (where f.customer_id is not null) as customers
    from fuel f
    left join hist h on h.vehicle_id = f.vehicle_id
    left join lateral (
      select true as found, va.customer_id from core.vehicle_assignments va
      where va.vehicle_id = f.vehicle_id and va.start_date <= f.date and (va.end_date is null or va.end_date >= f.date)
      limit 1
    ) cov on true
    group by f.vehicle_id
  ),
  per as (
    select v.id as vehicle_id, v.reg_no, v.status::text as vehicle_status,
           coalesce((select label from cust where cust.id = v.assigned_customer_id), case when v.assigned_customer_id is null then 'none' else v.assigned_customer_id || ' (unknown)' end) as cached_customer,
           case when o.vehicle_id is null then 'none'
                else coalesce((select label from cust where cust.id = o.customer_id), 'no customer') || ' since ' || o.start_date end as open_assignment,
           coalesce(h.periods, 0)::int as assignment_periods, h.first_start, h.last_end,
           coalesce(g.gap_count, 0)::int as gap_count, coalesce(fv.entries, 0)::int as fuel_entries,
           coalesce(fv.outside_history, 0)::int as fuel_outside_history, coalesce(fv.stamp_mismatch, 0)::int as fuel_stamp_mismatch,
           coalesce(fv.customers, 'none') as fuel_entry_customers,
           array_remove(array[
             case when h.vehicle_id is null then 'NO_HISTORY' end,
             case when o.vehicle_id is not null and o.customer_id is distinct from v.assigned_customer_id then 'CACHE_MISMATCH' end,
             case when h.vehicle_id is not null and h.open_periods = 0 and v.assigned_customer_id is not null then 'NO_OPEN_PERIOD' end,
             case when coalesce(g.gap_count, 0) > 0 then 'HISTORY_GAP' end,
             case when coalesce(fv.outside_history, 0) > 0 then 'FUEL_OUTSIDE_HISTORY' end,
             case when coalesce(fv.stamp_mismatch, 0) > 0 then 'FUEL_STAMP_MISMATCH' end
           ], null) as findings
    from core.vehicles v
    left join hist h on h.vehicle_id = v.id
    left join open_a o on o.vehicle_id = v.id
    left join gaps g on g.vehicle_id = v.id
    left join fuel_v fv on fv.vehicle_id = v.id
  )
  select 0 as sort_group, 'SUMMARY' as status, null::text as vehicle_id, null::text as reg_no, null::text as vehicle_status,
         null::text as cached_customer, null::text as open_assignment, null::int as assignment_periods, null::date as first_start,
         null::date as last_end, null::int as gap_count, null::int as fuel_entries, null::int as fuel_outside_history,
         null::int as fuel_stamp_mismatch, null::text as fuel_entry_customers,
         count(*) || ' vehicles · ' || count(*) filter (where findings = '{}') || ' OK · NO_HISTORY ' || count(*) filter (where 'NO_HISTORY' = any (findings))
           || ' · CACHE_MISMATCH ' || count(*) filter (where 'CACHE_MISMATCH' = any (findings))
           || ' · NO_OPEN_PERIOD ' || count(*) filter (where 'NO_OPEN_PERIOD' = any (findings))
           || ' · HISTORY_GAP ' || count(*) filter (where 'HISTORY_GAP' = any (findings))
           || ' · FUEL_OUTSIDE_HISTORY ' || count(*) filter (where 'FUEL_OUTSIDE_HISTORY' = any (findings))
           || ' · FUEL_STAMP_MISMATCH ' || count(*) filter (where 'FUEL_STAMP_MISMATCH' = any (findings))
           || ' · assignment rows ' || (select count(*) from core.vehicle_assignments) as detail
  from per
  union all
  select case when findings = '{}' then 2 else 1 end, coalesce(nullif(array_to_string(findings, ', '), ''), 'OK'),
         vehicle_id, reg_no, vehicle_status, cached_customer, open_assignment, assignment_periods, first_start, last_end,
         gap_count, fuel_entries, fuel_outside_history, fuel_stamp_mismatch, fuel_entry_customers,
         case when findings = '{}' then 'Resolved from its assignment rows; cache and fuel stamps agree.'
              when 'NO_HISTORY' = any (findings) then 'No assignment row: the app infers the customer from the cached customer and fuel entries; the database does not check Maintenance invoices for it.'
              else 'Assignment rows exist (Maintenance checks against them); the cached customer or fuel stamps disagree somewhere — see the counts.' end
  from per
) r
order by sort_group, status, reg_no;
