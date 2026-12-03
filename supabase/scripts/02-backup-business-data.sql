-- READ-ONLY. Backup of every business table, the audit trail and the configuration, as one JSON document, before a reset.
-- Run in the SQL Editor; download the single result cell (or copy it) and keep it outside Supabase.
-- Verify: the counts in "row_counts" must equal the number of rows in each "tables" entry, and must match
-- 03-reset-business-data.sql's preview. Tables that don't exist yet (migrations not applied) show null.
-- Alternatively, with CLI access: npx supabase db dump --linked --data-only --schema core,fuel,finance,ops,billing,audit -f <file>.sql
create or replace function pg_temp.rows_of(t text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  if to_regclass(t) is null then return null; end if;
  execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from %s x', t) into r;
  return r;
end $$;

with t(name) as (values
  ('core.customers'), ('core.customer_status_periods'), ('core.customer_pricing'), ('core.customer_route_rates'),
  ('core.drivers'), ('core.vehicles'), ('core.vehicle_driver_periods'), ('core.vehicle_company_periods'), ('core.vehicle_document_alerts'), ('core.vehicle_status_periods'), ('core.vehicle_assignments'), ('core.month_locks'),
  ('core.companies'), ('core.vehicle_types'), ('core.app_settings'),
  -- Expense (Phase 2B, 20261128000000): backed up, never reset.
  ('expense.import_batches'), ('expense.import_items'), ('expense.brokers'), ('expense.entries'), ('expense.entry_vehicles'), ('expense.month_locks'), ('expense.broker_allocations'),
  ('fuel.fuel_stations'), ('fuel.tankers'), ('fuel.diesel_entries'), ('fuel.tanker_loads'), ('fuel.tanker_transfers'),
  ('fuel.tanker_adjustments'), ('fuel.adblue_purchases'), ('fuel.adblue_entries'), ('fuel.adblue_vendors'), ('fuel.adblue_payments'), ('fuel.adblue_payment_allocations'), ('fuel.industrial_supplies'), ('fuel.industrial_supply_allocations'),
  ('finance.payment_categories'), ('finance.payments'), ('finance.payment_allocations'),
  ('ops.trips'), ('ops.tyre_masters'), ('ops.tyre_invoices'), ('ops.tyre_invoice_items'), ('ops.tyre_payments'), ('ops.tyre_payment_allocations'),
  -- Maintenance (20261202000100): its lists, invoices, items, attachment metadata (the files are in Storage) and the file-cleanup queue.
  ('ops.maintenance_masters'), ('ops.maintenance_invoices'), ('ops.maintenance_invoice_items'), ('ops.maintenance_attachments'), ('ops.maintenance_storage_purges'),
  ('billing.invoices'), ('billing.invoice_lines'), ('billing.invoice_line_trips'),
  -- the audit trail and role permissions too (4 Nov 2026: the clean reset can clear the audit trail)
  ('audit.events'), ('audit.reviews'), ('core.role_permissions')
)
select jsonb_build_object(
  'format', 'vishal-erp-db-backup',
  'exported_at', now(),
  'row_counts', (select jsonb_object_agg(name, jsonb_array_length(coalesce(pg_temp.rows_of(name), '[]'::jsonb))) from t),
  'tables', (select jsonb_object_agg(name, pg_temp.rows_of(name)) from t)
) as backup,
  (select jsonb_object_agg(name, jsonb_array_length(coalesce(pg_temp.rows_of(name), '[]'::jsonb))) from t) as row_counts;
