-- READ-ONLY. Which migrations from 20261117000000 to 20261206000000 are applied on this database — written 7 Dec 2026
-- after 20261206000000_maintenance_adblue_profiles.sql stopped with "apply 20261202000100, 20261202000200 and
-- 20261205000100 first". Run in the Supabase SQL Editor of project dqnoducqiootfvkzskhu and send the whole result.
-- One SELECT over the system catalogs (pg_class, pg_attribute, pg_proc, pg_namespace, pg_enum, pg_trigger, pg_policies)
-- plus core.role_permissions, storage.buckets and storage.objects, which exist on every database that reached
-- 20261116000000. No dynamic SQL, no XML: it never names a table that may be missing, so it runs whatever is applied.
-- Each row tests the object that migration's own "already applied" guard tests; pg_class / pg_attribute / pg_proc see
-- every object whatever the running role's privileges. No business record is shown.
--
-- Fixed 7 Dec 2026: the first version read the CLI migration history and the bill count through
-- xpath(query_to_xml(...)), which fails with "could not parse XML document … Document is empty" when the query returns
-- no row (and with "Extra content" when it returns several).
--
-- Output: no | migration | applied (yes / no / partly; info for facts) | detail.
set transaction read only;
select no, migration, applied, detail
from (values
  ( 1, '20261117000000_tyre_data', case when to_regclass('ops.tyre_invoices') is not null then 'yes' else 'no' end, 'ops.tyre_invoices'),
  ( 2, '20261117000100_tyre_payments', case when to_regclass('ops.tyre_payments') is not null then 'yes' else 'no' end, 'ops.tyre_payments'),
  ( 3, '20261117000200_station_payment_tds', case when exists (select 1 from pg_attribute where attrelid = to_regclass('finance.payments') and attname = 'tds_rate' and not attisdropped) then 'yes' else 'no' end, 'finance.payments.tds_rate'),
  ( 4, '20261117000300_tyre_payment_tds_edit', case when exists (select 1 from pg_attribute where attrelid = to_regclass('ops.tyre_payments') and attname = 'tds_rate' and not attisdropped) then 'yes' else 'no' end, 'ops.tyre_payments.tds_rate'),
  ( 5, '20261118000000_adblue_supplier_payments', case when to_regclass('fuel.adblue_payments') is not null then 'yes' else 'no' end, 'fuel.adblue_payments'),
  ( 6, '20261118000100_adblue_direct_purchase_payments', case when exists (select 1 from pg_attribute where attrelid = to_regclass('fuel.adblue_payment_allocations') and attname = 'entry_id' and not attisdropped) then 'yes' else 'no' end, 'fuel.adblue_payment_allocations.entry_id'),
  ( 7, '20261118000200_tanker_transfer_adjustment_edit', case when exists (select 1 from pg_policies where schemaname = 'fuel' and tablename in ('tanker_transfers', 'tanker_adjustments') and cmd = 'UPDATE') then 'yes' else 'no' end, 'UPDATE rules on fuel.tanker_transfers / adjustments'),
  ( 8, '20261121000000_vehicle_puc_and_drivers', case when to_regclass('core.vehicle_driver_periods') is not null then 'yes' else 'no' end, 'core.vehicle_driver_periods'),
  ( 9, '20261121000100_driver_licence_unique', case when to_regclass('core.drivers_license_no_key') is not null then 'yes' else 'no' end, 'core.drivers_license_no_key'),
  (10, '20261122000000_vehicle_document_alerts', case when to_regclass('core.vehicle_document_alerts') is not null then 'yes' else 'no' end, 'core.vehicle_document_alerts'),
  (11, '20261122000100_vehicle_document_alert_enforcement', case when exists (select 1 from pg_trigger where tgrelid = to_regclass('core.vehicles') and tgname = 'vehicles_document_alerts') then 'yes' else 'no' end, 'trigger vehicles_document_alerts'),
  (12, '20261127000000_driver_master_company_periods', case when to_regclass('core.vehicle_company_periods') is not null then 'yes' else 'no' end, 'core.vehicle_company_periods'),
  (13, '20261128000000_expense_schema', case when to_regclass('expense.entries') is not null then 'yes' when to_regnamespace('expense') is not null then 'partly' else 'no' end, 'schema expense, expense.entries'),
  (14, '20261129000000_erp_role_emp1', case when exists (select 1 from pg_enum where enumtypid = to_regtype('public.erp_role') and enumlabel = 'EMP1') then 'yes' else 'no' end, 'erp_role value EMP1'),
  (15, '20261129000100_emp1_profile', case when to_regprocedure('private.expense_section_ok(text)') is not null then 'yes' else 'no' end, 'private.expense_section_ok'),
  (16, '20261129000200_owner_expense_access', case when exists (select 1 from core.role_permissions where role::text = 'OWNER' and permission like 'expenses%') then 'yes' else 'no' end, 'OWNER expenses:*'),
  (17, '20261129000300_emp1_expense_create', case when exists (select 1 from core.role_permissions where role::text = 'EMP1' and permission = 'expenses:create') then 'yes' else 'no' end, 'EMP1 expenses:create'),
  (18, '20261202000000_broker_allocations', case when to_regclass('expense.broker_allocations') is not null then 'yes' else 'no' end, 'expense.broker_allocations'),
  (19, '20261202000100_maintenance_schema',
      case when (select count(*) from unnest(array['ops.maintenance_masters', 'ops.maintenance_invoices', 'ops.maintenance_invoice_items', 'ops.maintenance_attachments', 'ops.maintenance_storage_purges']) t where to_regclass(t) is not null) = 5
                and exists (select 1 from core.role_permissions where permission like 'maintenance%') then 'yes'
           when exists (select 1 from unnest(array['ops.maintenance_masters', 'ops.maintenance_invoices', 'ops.maintenance_invoice_items', 'ops.maintenance_attachments', 'ops.maintenance_storage_purges']) t where to_regclass(t) is not null)
                or exists (select 1 from core.role_permissions where permission like 'maintenance%')
                or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname like 'maintenance%') then 'partly'
           else 'no' end,
      'the five ops.maintenance_* tables and the maintenance permission rows'),
  (20, '20261202000200_maintenance_storage',
      case when exists (select 1 from storage.buckets where id = 'maintenance-bills') and to_regprocedure('private.maintenance_object_ok(text,text)') is not null then 'yes'
           when exists (select 1 from storage.buckets where id = 'maintenance-bills') or to_regprocedure('private.maintenance_object_ok(text,text)') is not null then 'partly'
           else 'no' end,
      'bucket maintenance-bills, private.maintenance_object_ok'),
  (21, '20261203000000_backup_verification', case when to_regprocedure('private.backup_row_counts()') is not null then 'yes' else 'no' end, 'private.backup_row_counts'),
  (22, '20261205000000_diesel_mileage_alerts', case when to_regclass('fuel.diesel_mileage_alerts') is not null then 'yes' else 'no' end, 'fuel.diesel_mileage_alerts'),
  (23, '20261205000100_maintenance_discount', case when exists (select 1 from pg_attribute where attrelid = to_regclass('ops.maintenance_invoices') and attname = 'discount_type' and not attisdropped) then 'yes' else 'no' end, 'ops.maintenance_invoices.discount_type'),
  (24, '20261206000000_maintenance_adblue_profiles', case when exists (select 1 from core.role_permissions where role::text in ('ADBLUE', 'TATA_ADBLUE') and permission like 'maintenance%') then 'yes' else 'no' end, 'ADBLUE maintenance:* rows'),
  -- Facts for the diagnosis (not migrations):
  (25, 'INFO: what the 20261206000000 guard sees', 'info',
      'ops.maintenance_invoices ' || case when to_regclass('ops.maintenance_invoices') is null then 'MISSING' else 'present' end
      || ' · discount_type via information_schema (what the guard reads) ' || case when exists (select 1 from information_schema.columns where table_schema = 'ops' and table_name = 'maintenance_invoices' and column_name = 'discount_type') then 'visible' else 'NOT visible' end
      || ' · via pg_attribute ' || case when exists (select 1 from pg_attribute where attrelid = to_regclass('ops.maintenance_invoices') and attname = 'discount_type' and not attisdropped) then 'present' else 'absent' end
      || ' · running as ' || current_user
      || ' · table owner ' || coalesce((select pg_get_userbyid(relowner) from pg_class where oid = to_regclass('ops.maintenance_invoices')), '—')),
  (26, 'INFO: Maintenance tables (exact row counts: query B below, only if all are present)', 'info',
      (select string_agg(t || ' ' || case when to_regclass('ops.' || t) is null then 'absent' else 'present' end, ' · ' order by o)
       from unnest(array['maintenance_masters', 'maintenance_invoices', 'maintenance_invoice_items', 'maintenance_attachments', 'maintenance_storage_purges']) with ordinality as x(t, o))),
  (27, 'INFO: files in bucket maintenance-bills (exact)', 'info',
      (select count(*)::text from storage.objects where bucket_id = 'maintenance-bills')),
  (28, 'INFO: Supabase CLI migration history table', 'info',
      case when to_regclass('supabase_migrations.schema_migrations') is null then 'absent'
           else 'present — not read: migrations run in the SQL Editor are never recorded there, so rows 1–24 decide' end)
) as t(no, migration, applied, detail)
order by no;

-- B. EXACT Maintenance row counts — OPTIONAL, and ONLY if row 26 above lists every Maintenance table "present"
--    (otherwise it fails with "relation does not exist", changing nothing). Remove the leading "-- " from the four lines
--    below, select them and run them on their own:
-- set transaction read only;
-- select (select count(*) from ops.maintenance_invoices) as bills, (select count(*) from ops.maintenance_invoice_items) as bill_lines,
--        (select count(*) from ops.maintenance_attachments) as file_records, (select count(*) from ops.maintenance_masters) as suppliers_and_items,
--        (select count(*) from storage.objects where bucket_id = 'maintenance-bills') as files_in_bucket;
