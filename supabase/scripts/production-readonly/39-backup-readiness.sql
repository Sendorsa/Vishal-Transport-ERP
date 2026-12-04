-- READ-ONLY. Two SELECTs; nothing is changed. Run in the Supabase SQL Editor (default role), each query separately.
-- Complete database backup — Production readiness (4 Dec 2026). Run AFTER 38-backup-discovery-preflight.sql and BEFORE
-- applying migration 20261203000000_backup_verification.sql (that migration goes in the SQL Editor as one script, on its
-- own — never `supabase db push`, which would also apply every earlier pending migration, e.g. the paused Maintenance ones).
-- Query 1 uses the backup's discovery rule (APP_TABLE_WHERE in src/lib/server/backup/system-backup.ts, 02 and the
-- migration; same platform list). Its table list = every table the repository's migrations create (58, 5 Dec 2026: + fuel.diesel_mileage_alerts) —
-- after a migration adds a table, add it here too. If either query's result differs from "Expected", stop and ask.
--

-- Query 1 — Production's discovered tables vs the 58 the repository's migrations create (same rule as the backup).
-- Expected: only "NOT IN PRODUCTION" rows (6 of them while the 5 Maintenance tables and fuel.diesel_mileage_alerts aren't applied) and NO "NO MIGRATION CREATES IT" row.
with repo(t) as (
  select unnest(array['audit.events', 'audit.reviews', 'billing.invoice_line_trips', 'billing.invoice_lines', 'billing.invoices', 'core.app_settings', 'core.companies', 'core.customer_pricing', 'core.customer_route_rates', 'core.customer_status_periods', 'core.customers', 'core.drivers', 'core.month_locks', 'core.profile_customer_access', 'core.role_permissions', 'core.vehicle_assignments', 'core.vehicle_company_periods', 'core.vehicle_document_alerts', 'core.vehicle_driver_periods', 'core.vehicle_status_periods', 'core.vehicle_types', 'core.vehicles', 'expense.broker_allocations', 'expense.brokers', 'expense.entries', 'expense.entry_vehicles', 'expense.import_batches', 'expense.import_items', 'expense.month_locks', 'finance.payment_allocations', 'finance.payment_categories', 'finance.payments', 'fuel.adblue_entries', 'fuel.adblue_payment_allocations', 'fuel.adblue_payments', 'fuel.adblue_purchases', 'fuel.adblue_vendors', 'fuel.diesel_entries', 'fuel.diesel_mileage_alerts', 'fuel.fuel_stations', 'fuel.industrial_supplies', 'fuel.industrial_supply_allocations', 'fuel.tanker_adjustments', 'fuel.tanker_loads', 'fuel.tanker_transfers', 'fuel.tankers', 'ops.maintenance_attachments', 'ops.maintenance_invoice_items', 'ops.maintenance_invoices', 'ops.maintenance_masters', 'ops.maintenance_storage_purges', 'ops.trips', 'ops.tyre_invoice_items', 'ops.tyre_invoices', 'ops.tyre_masters', 'ops.tyre_payment_allocations', 'ops.tyre_payments', 'public.profiles'])
), prod(t) as (
  select n.nspname || '.' || c.relname
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and not c.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
    and n.nspname <> all (array['_analytics', '_realtime', '_supavisor', 'auth', 'cron', 'extensions', 'graphql', 'graphql_public', 'net', 'pgbouncer', 'pgmq', 'pgsodium', 'pgsodium_masks', 'pgtle', 'realtime', 'repack', 'storage', 'supabase_functions', 'supabase_migrations', 'tiger', 'tiger_data', 'topology', 'vault'])
    and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
)
select coalesce(r.t, p.t) as table_name,
  case when p.t is null then 'NOT IN PRODUCTION (its migration is not applied)' else 'IN PRODUCTION, NO MIGRATION CREATES IT' end as finding
from repo r full join prod p on p.t = r.t
where r.t is null or p.t is null
order by 2, 1;

-- Query 2 — prerequisites of migration 20261203000000 and of the Settings export.
-- Expected: rolbypassrls (or rolsuper) true, storage_objects_readable true, is_dev_present true, already_applied false,
-- dev_permissions = '*'.
select current_user as role, r.rolsuper, r.rolbypassrls,
  has_table_privilege('storage.objects', 'SELECT') and has_table_privilege('storage.buckets', 'SELECT') as storage_objects_readable,
  to_regprocedure('private.is_dev()') is not null as is_dev_present,
  to_regprocedure('private.backup_row_counts()') is not null as already_applied,
  (select string_agg(permission, ', ' order by permission) from core.role_permissions where role = 'DEV') as dev_permissions,
  (select count(*) from storage.objects) as storage_objects,
  (select count(*) from public.profiles where user_id is not null) as linked_accounts,
  current_setting('server_version') as server_version
from pg_roles r where r.rolname = current_user;
