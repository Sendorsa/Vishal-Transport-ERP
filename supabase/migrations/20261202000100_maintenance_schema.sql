-- Vehicle Service → Maintenance (owner, 2 Dec 2026): maintenance / workshop invoices with their items, the supplier and
-- item lists, and the metadata of each invoice's bill attachments (the files live in the private Storage bucket
-- `maintenance-bills`, created by 20261202000200_maintenance_storage.sql). Run ONCE in the Supabase Dashboard → SQL
-- Editor as one script, AFTER supabase/scripts/production-readonly/35-maintenance-preflight.sql shows no STOP. It opens
-- its own transaction: any error — or a guard below — changes nothing. Then run 20261202000200 and
-- 36-maintenance-post-apply.sql.
--
-- Requires (checked below, by object): the audit system and the 16 Nov 2026 delete rule (private.can(…, 'delete') =
-- Owner / Dev), month locks, vehicle assignment history, Supabase Storage (storage.objects) readable past its row level
-- security by the role running this, and — because both check the exact text of the two functions this migration extends
-- and would refuse to run after it — the Expense migration (20261128000000) and the EMP 1 profile (20261129000100). Of their objects it
-- changes only two functions, each rebuilt from its CURRENT definition on this database and verified before COMMIT:
-- private.module_resource gains ONE mapping ('Maintenance' → 'maintenance'), and private.changed_modules (the 20-second
-- change polling) is wrapped so it names Maintenance only to roles with Maintenance access. It adds one RESTRICTIVE read
-- rule on audit.events (Maintenance events only for roles with Maintenance access); every existing rule stays as it is.
--
-- Permissions (owner, 3 Dec 2026 — temporary): Maintenance is DEV ONLY. A new resource `maintenance` with NO permission
-- rows, so only Dev's '*' matches it (src/lib/permissions.ts: UNRELEASED); the Owner, the Employee, EMP 1 and the AdBlue
-- profiles get nothing — no table, file, audit event or polling entry. The migration stops if any other role holds '*'
-- (that would grant it). Releasing it later = a migration adding `maintenance:*` rows for those roles (and removing it
-- from UNRELEASED); every rule below is already written for that, and permanent deletion would stay Owner / Dev
-- (private.can(…, 'delete'), in RLS, the audit rule "no DELETED event without the right to delete", the item-delete guard
-- and the file-cleanup functions). List entries are never deleted (no grant). Invoices are archived and restored (status),
-- which never touches their files.
--
-- Amounts: an invoice's base amount = Σ its item prices (checked at COMMIT); its CGST, SGST, IGST and total are GENERATED
-- from the invoice-level tax rate — GST = round(base × rate / 100, 2), split CGST = round(GST / 2, 2) and SGST = GST −
-- CGST, or IGST = GST; total = base + GST — exactly the app's calculateTax (src/domain/pricing.ts) and Tyre's rounding.
-- Names: the supplier's and each item's name are copied onto the invoice when chosen and never change afterwards (a
-- rename or archive of a list entry changes only the list). Company: checked against the vehicle's assignment on the
-- invoice date. Every change needs its audit event in the same transaction; money / link edits, archive and restore need
-- a reason. Monthly Sheet Lock: as Tyre (an invoice's date; its items and attachments through it).
--
-- Additive: five new tables, their functions, triggers and policies; one restrictive read rule on audit.events; one
-- module_resource line; changed_modules wrapped. No permission row (Dev only).
-- Rollback: supabase/scripts/14-rollback-maintenance.sql (only while Maintenance holds no data and no audit event).

begin;

do $$
declare
  src text;
begin
  if to_regclass('ops.maintenance_masters') is not null or to_regclass('ops.maintenance_invoices') is not null
     or to_regclass('ops.maintenance_invoice_items') is not null or to_regclass('ops.maintenance_attachments') is not null
     or to_regclass('ops.maintenance_storage_purges') is not null
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname like 'maintenance%')
     or exists (select 1 from core.role_permissions where permission like 'maintenance%') then
    raise exception 'Maintenance migration stopped: it is already applied (fully or partly). Nothing was changed.';
  end if;
  if to_regprocedure('private.require_audit_event()') is null or to_regprocedure('private.require_parent_audit_event()') is null
     or to_regprocedure('private.edit_delete_guard()') is null or to_regprocedure('private.can(text,text)') is null
     or to_regprocedure('private.month_open(date)') is null or to_regprocedure('private.erp_role()') is null
     or to_regprocedure('private.current_profile_id()') is null or to_regprocedure('private.new_id(text)') is null
     or to_regprocedure('private.touch_updated_at()') is null or to_regprocedure('private.module_resource(text)') is null
     or to_regclass('core.vehicle_assignments') is null or to_regclass('core.month_locks') is null or to_regclass('audit.events') is null
     or not exists (select 1 from pg_constraint where conname = 'vehicle_assignments_no_overlap' and conrelid = to_regclass('core.vehicle_assignments')) then
    raise exception 'Maintenance migration stopped: the audit system, the 16 Nov 2026 delete rule, month locks or the vehicle assignment history is missing — apply the earlier migrations first. Nothing was changed.';
  end if;
  -- Dev only: no role but DEV may hold '*' (it would match the new resource without any row).
  if exists (select 1 from core.role_permissions where permission = '*' and role::text <> 'DEV') then
    raise exception 'Maintenance migration stopped: a role other than DEV holds ''*'' and would get Maintenance. Nothing was changed.';
  end if;
  -- Order (review, 3 Dec 2026): Expense and EMP 1 check the exact text of module_resource / changed_modules before
  -- replacing them, so applied after this migration they would refuse for ever. They must already be in.
  if to_regnamespace('expense') is null or to_regclass('expense.entries') is null
     or not exists (select 1 from pg_enum where enumtypid = 'public.erp_role'::regtype and enumlabel = 'EMP1')
     or to_regprocedure('private.expense_section_ok(text)') is null then
    raise exception 'Maintenance migration stopped: apply the Expense migration (20261128000000) and the EMP 1 role and profile (20261129000000, 20261129000100) first — applied after this one they could never run. Nothing was changed.';
  end if;
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'Maintenance migration stopped: Supabase Storage (storage.objects, storage.buckets) is missing. Nothing was changed.';
  end if;
  -- The attachment checks (and 20261202000200's file cleanup) read storage.objects as the role running this: it must see
  -- every row (superuser or BYPASSRLS) and may read the table — otherwise a stored file would look absent.
  if not coalesce((select r.rolsuper or r.rolbypassrls from pg_roles r where r.rolname = current_user), false)
     or not has_table_privilege(current_user, 'storage.objects', 'SELECT') or not has_table_privilege(current_user, 'storage.buckets', 'SELECT') then
    raise exception 'Maintenance migration stopped: the role running it (%) can''t read storage.objects / storage.buckets past their row level security. Nothing was changed.', current_user;
  end if;
  -- module_resource is rebuilt from its current text below: it must be the shape every earlier migration wrote.
  select prosrc into src from pg_proc where oid = 'private.module_resource(text)'::regprocedure
    and provolatile = 'i' and proconfig = array['search_path=""'];
  if src is null or src like '%''Maintenance''%' or (length(src) - length(replace(src, 'else ''audit'' end', ''))) <> length('else ''audit'' end') then
    raise exception 'Maintenance migration stopped: private.module_resource on this database is not in the expected form (one "else ''audit'' end", immutable, empty search_path). Inspect it first. Nothing was changed.';
  end if;
  -- changed_modules is wrapped below: it must be the SQL function every earlier migration wrote.
  if not exists (select 1 from pg_proc p join pg_language l on l.oid = p.prolang
                 where p.oid = to_regprocedure('private.changed_modules(timestamp with time zone)') and l.lanname = 'sql' and p.provolatile = 's'
                   and p.prosecdef and p.proretset and p.prorettype = 'text'::regtype and p.proconfig = array['search_path=""'] and p.prosrc not like '%Maintenance%' and p.prosrc not like '%;%')
     or exists (select 1 from pg_policies where schemaname = 'audit' and tablename = 'events' and policyname ilike 'maintenance%') then
    raise exception 'Maintenance migration stopped: private.changed_modules or the audit.events rules are not in the expected form. Inspect them first. Nothing was changed.';
  end if;
end $$;

/* ------------------------------------------------------------------ the lists: suppliers / workshops and maintenance items */

create table ops.maintenance_masters (
  id text primary key default private.new_id('mms'),
  kind text not null check (kind in ('SUPPLIER', 'ITEM')),
  name text not null check (btrim(name) <> '' and length(name) <= 120),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'ARCHIVED')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (kind, id) -- for the kind-checked foreign keys below
);
comment on table ops.maintenance_masters is 'Maintenance lists: suppliers / workshops and maintenance items. Never deleted: renamed, archived and restored. A rename never changes an invoice (it keeps the name it was saved with).';
-- One value per name in each list, spaces / case ignored (the app's masterKey: trim, collapse whitespace, lower case).
create unique index maintenance_masters_name_key on ops.maintenance_masters (kind, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

/* ------------------------------------------------------------------ invoices and their items */

create table ops.maintenance_invoices (
  id text primary key default private.new_id('mnt') check (id ~ '^[A-Za-z0-9_-]{1,64}$'), -- part of every bill's Storage path
  invoice_no text not null check (btrim(invoice_no) <> '' and length(invoice_no) <= 60),
  -- The duplicate warning's key (same supplier + same number, spaces / case ignored). Never unique: a warning only.
  invoice_no_key text generated always as (upper(btrim(regexp_replace(invoice_no, '\s+', ' ', 'g')))) stored,
  date date not null,
  vehicle_id text not null references core.vehicles (id),
  customer_id text references core.customers (id), -- the vehicle's customer on `date` (checked at COMMIT); null only for office
  -- "Office / No Customer": only when the vehicle has no customer on `date`. Exactly one of the two, always.
  office boolean not null default false check ((office and customer_id is null) or (not office and customer_id is not null)),
  supplier_kind text not null default 'SUPPLIER' check (supplier_kind = 'SUPPLIER'),
  supplier_id text not null,
  supplier_name text not null check (btrim(supplier_name) <> '' and length(supplier_name) <= 120), -- as when chosen
  -- One odometer reading for the whole invoice: a whole number of km. numeric + check, so a decimal is refused, never rounded.
  service_km numeric not null check (service_km >= 0 and service_km <= 99999999 and service_km = trunc(service_km)),
  tax_type text not null check (tax_type in ('CGST_SGST', 'IGST')),
  tax_rate numeric not null check (tax_rate >= 0 and tax_rate <= 100 and tax_rate = round(tax_rate, 2)), -- at most 2 decimals: refused, never rounded
  base_amount numeric(14, 2) not null check (base_amount >= 0 and base_amount <= 9999999999.99), -- = Σ item prices
  cgst numeric(14, 2) generated always as (case when tax_type = 'CGST_SGST' then round(round(base_amount * tax_rate / 100, 2) / 2, 2) else 0 end) stored,
  sgst numeric(14, 2) generated always as (case when tax_type = 'CGST_SGST' then round(base_amount * tax_rate / 100, 2) - round(round(base_amount * tax_rate / 100, 2) / 2, 2) else 0 end) stored,
  igst numeric(14, 2) generated always as (case when tax_type = 'IGST' then round(base_amount * tax_rate / 100, 2) else 0 end) stored,
  total_amount numeric(14, 2) generated always as (base_amount + round(base_amount * tax_rate / 100, 2)) stored,
  remarks text not null default '' check (length(remarks) <= 2000),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'ARCHIVED')), -- archived = out of the totals; restorable
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (supplier_kind, supplier_id) references ops.maintenance_masters (kind, id)
);
comment on table ops.maintenance_invoices is 'Maintenance invoices: one workshop bill for one vehicle. Base = Σ its items (ops.maintenance_invoice_items); tax and total generated from the invoice-level rate.';
create index maintenance_invoices_date_idx on ops.maintenance_invoices (date);
create index maintenance_invoices_vehicle_idx on ops.maintenance_invoices (vehicle_id, date);
create index maintenance_invoices_customer_idx on ops.maintenance_invoices (customer_id, date) where customer_id is not null;
create index maintenance_invoices_office_idx on ops.maintenance_invoices (date) where office;
create index maintenance_invoices_supplier_idx on ops.maintenance_invoices (supplier_id, date);
create index maintenance_invoices_duplicate_idx on ops.maintenance_invoices (supplier_id, invoice_no_key); -- warning lookup

create table ops.maintenance_invoice_items (
  id text primary key default private.new_id('mni'),
  invoice_id text not null references ops.maintenance_invoices (id) on delete cascade, -- permanent deletion of the invoice takes its items
  line_no int not null check (line_no >= 0),
  item_kind text not null default 'ITEM' check (item_kind = 'ITEM'),
  item_id text not null,
  item_name text not null check (btrim(item_name) <> '' and length(item_name) <= 120), -- as when chosen
  price numeric(14, 2) not null check (price >= 0 and price <= 9999999999.99),
  unique (invoice_id, line_no) deferrable initially deferred, -- lines can be renumbered within one edit
  foreign key (item_kind, item_id) references ops.maintenance_masters (kind, id)
);
comment on table ops.maintenance_invoice_items is 'Items of a maintenance invoice: a list item (its name as when chosen) and its price.';
create index maintenance_invoice_items_invoice_idx on ops.maintenance_invoice_items (invoice_id);
create index maintenance_invoice_items_item_idx on ops.maintenance_invoice_items (item_id);

/* ------------------------------------------------------------------ attachments (metadata only) and the file-cleanup queue */

create table ops.maintenance_attachments (
  id text primary key default private.new_id('mna') check (id ~ '^[A-Za-z0-9_-]{1,64}$'), -- part of the Storage path
  invoice_id text not null references ops.maintenance_invoices (id) on delete cascade, -- permanent deletion queues the file (trigger)
  file_ext text not null check (file_ext in ('jpg', 'png', 'pdf')),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'application/pdf')),
  -- The object's name in bucket maintenance-bills — built from ids only, never from the original file name.
  storage_path text not null unique check (storage_path = 'invoices/' || invoice_id || '/' || id || '.' || file_ext),
  file_name text not null check (btrim(file_name) <> '' and length(file_name) <= 255), -- shown to people only
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760), -- 10 MB
  -- PENDING: row made, upload under way (24 h); STORED: the file is in Storage (checked); EXPIRED: never completed — queued.
  status text not null default 'PENDING' check (status in ('PENDING', 'STORED', 'EXPIRED')),
  uploaded_by uuid not null default private.current_profile_id() references public.profiles (id),
  uploaded_by_role public.erp_role not null default private.erp_role(),
  stored_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check ((file_ext = 'pdf') = (mime_type = 'application/pdf') and (file_ext = 'png') = (mime_type = 'image/png')),
  check ((status = 'STORED') = (stored_at is not null))
);
comment on table ops.maintenance_attachments is 'Bill attachments of maintenance invoices (JPG / PNG / PDF, ≤ 10 MB, ≤ 10 live per invoice): metadata only; the file is the object storage_path in bucket maintenance-bills.';
create index maintenance_attachments_invoice_idx on ops.maintenance_attachments (invoice_id) where status <> 'EXPIRED';

-- Files to remove from Storage: added only by the attachment triggers (a permanent deletion, an expired upload) and the
-- orphan reconciliation; NEVER deleted (no grant, a guard, and every reset keeps it); completed only after the object is
-- confirmed gone. Removal itself goes through the Storage API (SQL deletes of storage rows are blocked by Supabase).
create table ops.maintenance_storage_purges (
  id bigint generated always as identity primary key,
  bucket_id text not null default 'maintenance-bills' check (bucket_id = 'maintenance-bills'),
  storage_path text not null,
  attachment_id text not null, -- no foreign key: the attachment is gone
  invoice_id text not null,
  reason text not null check (btrim(reason) <> ''),
  requested_at timestamptz not null default clock_timestamp(),
  requested_by uuid, -- the profile whose action queued it; null = system
  attempts int not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default clock_timestamp(),
  claimed_until timestamptz,
  last_attempt_at timestamptz,
  last_error text,
  completed_at timestamptz
);
comment on table ops.maintenance_storage_purges is 'Maintenance bill files queued for removal from Storage. Never deleted; retried with backoff until the object is confirmed gone.';
create unique index maintenance_purges_open_path on ops.maintenance_storage_purges (storage_path) where completed_at is null;
create index maintenance_purges_due_idx on ops.maintenance_storage_purges (next_attempt_at) where completed_at is null;

/* ------------------------------------------------------------------ invoices: names, archive / restore */

create function private.maintenance_invoice_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  -- Generated columns are excluded: BEFORE triggers don't see their new values.
  ignored constant text[] := array['updated_at', 'cgst', 'sgst', 'igst', 'total_amount', 'invoice_no_key'];
  m ops.maintenance_masters;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'ACTIVE' then
      raise exception 'A maintenance invoice is created active.' using errcode = 'check_violation';
    end if;
  else
    if new.id <> old.id then
      raise exception 'A maintenance invoice''s id never changes.' using errcode = 'check_violation';
    end if;
    new.created_at := old.created_at;
    if old.status = 'ARCHIVED' and new.status = 'ARCHIVED' and (to_jsonb(new) - ignored) <> (to_jsonb(old) - ignored) then
      raise exception 'Maintenance invoice % is archived: restore it before changing it.', old.invoice_no using errcode = 'check_violation';
    end if;
    if new.status <> old.status and (to_jsonb(new) - ignored - 'status') <> (to_jsonb(old) - ignored - 'status') then
      raise exception 'Archiving or restoring a maintenance invoice changes nothing else (invoice %).', old.invoice_no using errcode = 'check_violation';
    end if;
  end if;
  -- The supplier's name is copied when the supplier is chosen and never changes afterwards.
  if tg_op = 'INSERT' or new.supplier_id <> old.supplier_id then
    select * into m from ops.maintenance_masters where id = new.supplier_id and kind = 'SUPPLIER';
    if found then
      if m.status <> 'ACTIVE' then
        raise exception 'Supplier "%" is archived: restore it in the list before choosing it.', m.name using errcode = 'check_violation';
      end if;
      if new.supplier_name is distinct from m.name then
        raise exception 'The invoice must carry the supplier''s current name ("%").', m.name using errcode = 'check_violation';
      end if;
    end if;
  elsif new.supplier_name is distinct from old.supplier_name then
    raise exception 'The supplier name saved on an invoice never changes (it stays "%" even after the list entry is renamed).', old.supplier_name
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger maintenance_invoices_guard before insert or update on ops.maintenance_invoices
  for each row execute function private.maintenance_invoice_guard();

create function private.maintenance_item_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  inv text;
  st text;
  m ops.maintenance_masters;
begin
  if tg_op = 'DELETE' then
    inv := old.invoice_id;
  else
    inv := new.invoice_id;
  end if;
  if tg_op = 'UPDATE' and (new.invoice_id <> old.invoice_id or new.id <> old.id) then
    raise exception 'A maintenance item never moves to another invoice.' using errcode = 'check_violation';
  end if;
  select status into st from ops.maintenance_invoices where id = inv; -- none while its invoice is being deleted
  if st = 'ARCHIVED' then
    raise exception 'The invoice is archived: restore it before changing its items.' using errcode = 'check_violation';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  -- The item's name is copied when the item is chosen and never changes afterwards.
  if tg_op = 'INSERT' or new.item_id <> old.item_id then
    select * into m from ops.maintenance_masters where id = new.item_id and kind = 'ITEM';
    if found then
      if m.status <> 'ACTIVE' then
        raise exception 'Maintenance item "%" is archived: restore it in the list before choosing it.', m.name using errcode = 'check_violation';
      end if;
      if new.item_name is distinct from m.name then
        raise exception 'The invoice must carry the item''s current name ("%").', m.name using errcode = 'check_violation';
      end if;
    end if;
  elsif new.item_name is distinct from old.item_name then
    raise exception 'An item name saved on an invoice never changes (it stays "%" even after the list entry is renamed).', old.item_name
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger maintenance_invoice_items_guard before insert or update or delete on ops.maintenance_invoice_items
  for each row execute function private.maintenance_item_guard();

/* ------------------------------------------------------------------ checked at COMMIT: items, company, reasons, line deletes */

-- At least one item, and the base amount = Σ item prices (a new invoice and its items are written together).
create function private.maintenance_invoice_lines() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  inv text;
  base numeric;
  n integer;
  s numeric;
begin
  if tg_table_name = 'maintenance_invoices' then
    inv := new.id;
  elsif tg_op = 'DELETE' then
    inv := old.invoice_id;
  else
    inv := new.invoice_id;
  end if;
  select base_amount into base from ops.maintenance_invoices where id = inv;
  if not found then
    return null;
  end if;
  select count(*), coalesce(sum(price), 0) into n, s from ops.maintenance_invoice_items where invoice_id = inv;
  if n = 0 then
    raise exception 'A maintenance invoice needs at least one item (invoice %).', inv using errcode = 'check_violation';
  end if;
  if s <> base then
    raise exception 'Maintenance invoice %: its items add up to % but its base amount is %.', inv, s, base using errcode = 'check_violation';
  end if;
  return null;
end $$;
create constraint trigger maintenance_invoices_lines after insert or update on ops.maintenance_invoices
  deferrable initially deferred for each row execute function private.maintenance_invoice_lines();
create constraint trigger maintenance_invoice_items_lines after insert or update or delete on ops.maintenance_invoice_items
  deferrable initially deferred for each row execute function private.maintenance_invoice_lines();

-- The company is the vehicle's customer on the invoice date (at most one assignment covers a date: no overlap), or Office
-- when none does or the covering one has no customer. Checked when the invoice is made and whenever its date, vehicle or
-- company changes — not on archive / restore (history never moves). Exactly the app's rule (api periodsOf): a vehicle
-- WITH assignment rows is resolved from them alone; a vehicle with NONE is resolved by the app from the vehicle record and
-- its fuel entries (inferAssignments), which the database can't repeat — so it isn't checked here (review, 3 Dec 2026).
-- scripts/production-readonly/37-maintenance-assignment-diagnostic.sql lists those vehicles.
create function private.maintenance_invoice_company() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r ops.maintenance_invoices;
  owner_customer text;
begin
  if tg_op = 'UPDATE' and old.date = new.date and old.vehicle_id = new.vehicle_id
     and old.customer_id is not distinct from new.customer_id and old.office = new.office then
    return null;
  end if;
  select * into r from ops.maintenance_invoices where id = new.id;
  if not found then
    return null;
  end if;
  if not exists (select 1 from core.vehicle_assignments va where va.vehicle_id = r.vehicle_id) then
    return null; -- no assignment history: resolved by the app (inferAssignments), as for every other module
  end if;
  select va.customer_id into owner_customer from core.vehicle_assignments va
  where va.vehicle_id = r.vehicle_id and va.start_date <= r.date and (va.end_date is null or va.end_date >= r.date)
  limit 1;
  if owner_customer is not null then
    if r.office or r.customer_id is distinct from owner_customer then
      raise exception 'Maintenance invoice %: on % the vehicle belongs to customer % — the invoice must be recorded under that company.', r.invoice_no, r.date, owner_customer
        using errcode = 'check_violation';
    end if;
  elsif not r.office then
    raise exception 'Maintenance invoice %: the vehicle has no customer on % — record it as Office / No Customer.', r.invoice_no, r.date
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
create constraint trigger maintenance_invoices_company after insert or update on ops.maintenance_invoices
  deferrable initially deferred for each row execute function private.maintenance_invoice_company();

-- Reasons (owner, 2 Dec 2026): an edit of money or links (date, vehicle, company, supplier, invoice number, Service KM,
-- tax, base, or any item) needs a reason on the invoice's UPDATED event; archive and restore on their ARCHIVED / RESTORED
-- event; permanent deletion on its DELETED event (audit.events' own rule lets an empty reason through — not here).
-- Items created with their invoice, or removed with it, need none of their own.
create function private.maintenance_edit_reason() returns trigger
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
    elsif (o ->> 'status') is distinct from (n ->> 'status') then
      need := case when n ->> 'status' = 'ARCHIVED' then 'ARCHIVED' else 'RESTORED' end;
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
create constraint trigger maintenance_invoices_reason after update or delete on ops.maintenance_invoices
  deferrable initially deferred for each row execute function private.maintenance_edit_reason();
create constraint trigger maintenance_invoice_items_reason after insert or update or delete on ops.maintenance_invoice_items
  deferrable initially deferred for each row execute function private.maintenance_edit_reason();

-- Delete = Owner / Dev (16 Nov 2026): any other role removes an item only inside its invoice's audited edit, whose
-- "before" snapshot records that item (as tyre_item_delete_guard / edit_delete_guard do).
create function private.maintenance_item_delete_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.erp_role() is null or private.can('maintenance', 'delete') then
    return null;
  end if;
  if not exists (
    select 1 from audit.events e
    where e.txid = txid_current() and e.record_id = old.invoice_id and e.action = 'UPDATED'
      and e.after is not null and e.before @> jsonb_build_object('items', jsonb_build_array(jsonb_build_object('id', old.id)))
  ) then
    raise exception 'Only the Owner and Dev can delete records: a maintenance item (invoice %) is removed only by an audited edit of its invoice.', old.invoice_id
      using errcode = 'insufficient_privilege';
  end if;
  return null;
end $$;
create constraint trigger maintenance_invoice_items_edit_delete after delete on ops.maintenance_invoice_items
  deferrable initially deferred for each row execute function private.maintenance_item_delete_guard();

/* ------------------------------------------------------------------ attachments: limit, life cycle, audit, cleanup queue */

-- Can the CURRENT role (inside a security-definer function: its owner) see storage.objects as it really is? It needs
-- SELECT on the Storage tables and row level security out of the way (superuser or BYPASSRLS) — without both, a file that
-- exists would look absent. Every function that decides from storage.objects asks this first (not security definer, on
-- purpose: it must judge the caller's role).
create function private.maintenance_storage_readable() returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select r.rolsuper or r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user), false)
     and has_table_privilege(current_user, 'storage.objects', 'SELECT') and has_table_privilege(current_user, 'storage.buckets', 'SELECT')
$$;

-- Insert: an active invoice, at most 10 live (PENDING + STORED) — the invoice row is locked first, so two uploads at
-- once can't pass the limit. Always starts PENDING, now. Update: only the status moves, PENDING → STORED (the object is in
-- the bucket with this size and type, within 24 h) or PENDING → EXPIRED (after 24 h). Delete: not while archived.
create function private.maintenance_attachment_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  st text;
  live integer;
  meta jsonb;
begin
  if tg_op = 'DELETE' then
    select status into st from ops.maintenance_invoices where id = old.invoice_id; -- none while its invoice is being deleted
    if st = 'ARCHIVED' then
      raise exception 'The invoice is archived: restore it before removing an attachment.' using errcode = 'check_violation';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    select status into st from ops.maintenance_invoices where id = new.invoice_id for update;
    if st is distinct from 'ACTIVE' then
      raise exception 'Attachments are added only to an active maintenance invoice.' using errcode = 'check_violation';
    end if;
    select count(*) into live from ops.maintenance_attachments where invoice_id = new.invoice_id and status in ('PENDING', 'STORED');
    if live >= 10 then
      raise exception 'A maintenance invoice has at most 10 attachments.' using errcode = 'check_violation';
    end if;
    new.status := 'PENDING';
    new.stored_at := null;
    new.created_at := clock_timestamp();
    new.updated_at := new.created_at;
    return new;
  end if;
  if (to_jsonb(new) - 'status' - 'stored_at' - 'updated_at') <> (to_jsonb(old) - 'status' - 'stored_at' - 'updated_at') then
    raise exception 'Only an attachment''s status changes; its file, name, size and invoice never do.' using errcode = 'check_violation';
  end if;
  if new.status = old.status then
    new.stored_at := old.stored_at;
    return new;
  end if;
  if old.status = 'PENDING' and new.status = 'STORED' then
    select status into st from ops.maintenance_invoices where id = new.invoice_id;
    if st is distinct from 'ACTIVE' then
      raise exception 'Attachments are added only to an active maintenance invoice.' using errcode = 'check_violation';
    end if;
    if old.created_at <= clock_timestamp() - interval '24 hours' then
      raise exception 'This upload was not completed within 24 hours. Add the file again.' using errcode = 'check_violation';
    end if;
    if not private.maintenance_storage_readable() then
      raise exception 'The upload can''t be verified: the database can''t read Supabase Storage. Nothing was changed.' using errcode = 'insufficient_privilege';
    end if;
    select o.metadata into meta from storage.objects o where o.bucket_id = 'maintenance-bills' and o.name = new.storage_path;
    if not found then
      raise exception 'The file has not been uploaded yet.' using errcode = 'check_violation';
    end if;
    if (meta ->> 'size') is distinct from new.size_bytes::text or lower(meta ->> 'mimetype') is distinct from new.mime_type then
      raise exception 'The uploaded file does not match the attachment (size or type).' using errcode = 'check_violation';
    end if;
    new.stored_at := clock_timestamp();
    return new;
  end if;
  if old.status = 'PENDING' and new.status = 'EXPIRED' then
    if old.created_at > clock_timestamp() - interval '24 hours' then
      raise exception 'An upload expires only after 24 hours.' using errcode = 'check_violation';
    end if;
    new.stored_at := null;
    return new;
  end if;
  raise exception 'A stored or expired attachment never changes status.' using errcode = 'check_violation';
end $$;
create trigger maintenance_attachments_guard before insert or update or delete on ops.maintenance_attachments
  for each row execute function private.maintenance_attachment_guard();

-- Every change has its own audit event in the same transaction; a deletion has its own DELETED event or its invoice's
-- (permanent deletion of the invoice takes its attachments), with a reason of at least 3 characters.
create function private.maintenance_attachment_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  aid text := coalesce(n, o) ->> 'id';
  inv text := coalesce(n, o) ->> 'invoice_id';
begin
  if tg_op = 'UPDATE' and (o - 'updated_at') = (n - 'updated_at') then
    return null;
  end if;
  if tg_op <> 'DELETE' then
    if exists (select 1 from audit.events e where e.txid = txid_current() and e.record_id = aid) then
      return null;
    end if;
  elsif exists (select 1 from audit.events e where e.txid = txid_current() and e.record_id in (aid, inv) and e.action = 'DELETED') then
    if exists (select 1 from audit.events e where e.txid = txid_current() and e.record_id in (aid, inv) and e.action = 'DELETED'
               and length(btrim(coalesce(e.reason, ''))) >= 3) then
      return null;
    end if;
    raise exception 'Deleting a maintenance attachment (record %) needs a reason of at least 3 characters on its DELETED event.', aid
      using errcode = 'check_violation';
  end if;
  raise exception '% of ops.maintenance_attachments (record %) has no audit event in the same transaction.', tg_op, aid
    using errcode = 'integrity_constraint_violation';
end $$;
create constraint trigger maintenance_attachments_require_audit after insert or update or delete on ops.maintenance_attachments
  deferrable initially deferred for each row execute function private.maintenance_attachment_audit();

-- A deleted live attachment (its own deletion, or its invoice's) or an expired upload queues its file — at COMMIT, so
-- the reason comes from the transaction's DELETED event whichever order it was written in. Never twice while open.
create function private.maintenance_attachment_enqueue() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  why text;
begin
  if tg_op = 'DELETE' then
    if old.status = 'EXPIRED' then
      return null; -- queued when it expired
    end if;
    select e.reason into why from audit.events e
    where e.txid = txid_current() and e.record_id in (old.id, old.invoice_id) and e.action = 'DELETED' and btrim(coalesce(e.reason, '')) <> ''
    order by (e.record_id = old.id) desc, e.at desc limit 1;
    insert into ops.maintenance_storage_purges (storage_path, attachment_id, invoice_id, reason, requested_by)
    values (old.storage_path, old.id, old.invoice_id, coalesce(why, 'Attachment deleted'), private.current_profile_id())
    on conflict (storage_path) where completed_at is null do nothing;
  elsif new.status = 'EXPIRED' and old.status <> 'EXPIRED' then
    insert into ops.maintenance_storage_purges (storage_path, attachment_id, invoice_id, reason, requested_by)
    values (new.storage_path, new.id, new.invoice_id, 'Upload not completed within 24 hours', null)
    on conflict (storage_path) where completed_at is null do nothing;
  end if;
  return null;
end $$;
create constraint trigger maintenance_attachments_enqueue after update or delete on ops.maintenance_attachments
  deferrable initially deferred for each row execute function private.maintenance_attachment_enqueue();

-- The queue is never deleted from, and a queued file's identity never changes; a completed row stays completed.
create function private.maintenance_purge_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'The Maintenance file-cleanup queue is never deleted from.' using errcode = 'check_violation';
  end if;
  if (new.bucket_id, new.storage_path, new.attachment_id, new.invoice_id, new.reason, new.requested_at, new.requested_by)
     is distinct from (old.bucket_id, old.storage_path, old.attachment_id, old.invoice_id, old.reason, old.requested_at, old.requested_by)
     or (old.completed_at is not null and new.completed_at is distinct from old.completed_at) then
    raise exception 'A queued file''s path, reason and completion never change.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger maintenance_purges_guard before update or delete on ops.maintenance_storage_purges
  for each row execute function private.maintenance_purge_guard();

revoke all on function private.maintenance_invoice_guard(), private.maintenance_item_guard(), private.maintenance_invoice_lines(),
  private.maintenance_invoice_company(), private.maintenance_edit_reason(), private.maintenance_item_delete_guard(),
  private.maintenance_attachment_guard(), private.maintenance_attachment_audit(), private.maintenance_attachment_enqueue(),
  private.maintenance_purge_guard(), private.maintenance_storage_readable()
from public, anon, authenticated;

/* ------------------------------------------------------------------ audit: no change without its event */

create trigger maintenance_masters_touch before update on ops.maintenance_masters for each row execute function private.touch_updated_at();
create trigger maintenance_invoices_touch before update on ops.maintenance_invoices for each row execute function private.touch_updated_at();
create trigger maintenance_attachments_touch before update on ops.maintenance_attachments for each row execute function private.touch_updated_at();
create constraint trigger maintenance_masters_require_audit after insert or update or delete on ops.maintenance_masters
  deferrable initially deferred for each row execute function private.require_audit_event('id');
create constraint trigger maintenance_invoices_require_audit after insert or update or delete on ops.maintenance_invoices
  deferrable initially deferred for each row execute function private.require_audit_event('id');
-- An item changes only with its invoice's event (CREATED / UPDATED / DELETED of the invoice).
create constraint trigger maintenance_invoice_items_require_audit after insert or update or delete on ops.maintenance_invoice_items
  deferrable initially deferred for each row execute function private.require_parent_audit_event('invoice_id');

/* ------------------------------------------------------------------ permissions, grants and RLS */

-- Dev only (owner, 3 Dec 2026): NO permission rows — Dev's '*' is the only match (checked above: no other role holds '*').

-- Audit history, record history and the 20-second change polling map the module to its permission: rebuilt from the
-- CURRENT definition with one more line, every existing mapping kept — and verified.
do $$
declare
  src text := (select prosrc from pg_proc where oid = 'private.module_resource(text)'::regprocedure);
  names text[];
  before_map jsonb;
  after_map jsonb;
begin
  select coalesce(array_agg(m[1]), '{}') into names from regexp_matches(src, 'when ''([^'']+)'' then', 'g') as m;
  execute 'select coalesce(jsonb_object_agg(x, private.module_resource(x)), ''{}'') from unnest($1) x' into before_map using names;
  execute format('create or replace function private.module_resource(module text) returns text language sql immutable set search_path = '''' as %L',
                 replace(src, 'else ''audit'' end', 'when ''Maintenance'' then ''maintenance''' || chr(10) || '    else ''audit'' end'));
  execute 'select coalesce(jsonb_object_agg(x, private.module_resource(x)), ''{}'') from unnest($1) x' into after_map using names;
  if after_map is distinct from before_map or private.module_resource('Maintenance') <> 'maintenance' or private.module_resource('No such module') <> 'audit' then
    raise exception 'Maintenance migration stopped: rebuilding private.module_resource would change an existing mapping. Nothing was changed.';
  end if;
end $$;

-- Maintenance history only for roles with Maintenance access: a RESTRICTIVE rule, ANDed with the existing "Read audit
-- events" rule (left exactly as it is) — the Audit Log, record history and the deletion badge of everyone else never show
-- a Maintenance event.
create policy "Maintenance events: Maintenance access only" on audit.events as restrictive for select to authenticated
  using (module <> 'Maintenance' or (select private.can('maintenance', 'view')));
-- …and written only by roles that may change Maintenance (review, 3 Dec 2026: no forged history). A deletion event also
-- needs `delete` (the existing "Write own audit events" rule); SYSTEM events come only from the functions / the SQL Editor.
create policy "Maintenance events: written with Maintenance access only" on audit.events as restrictive for insert to authenticated
  with check (module <> 'Maintenance' or (select private.can('maintenance', 'create')) or (select private.can('maintenance', 'edit')));

-- The 20-second change polling (security definer, so it doesn't see that rule): the CURRENT function, unchanged inside,
-- filtered so it names Maintenance only to those roles. 14-rollback-maintenance.sql unwraps it to its exact text.
do $$
declare
  body text := (select prosrc from pg_proc where oid = 'private.changed_modules(timestamp with time zone)'::regprocedure); -- one query, no ';'
begin
  execute format('create or replace function private.changed_modules(p_since timestamptz) returns setof text language sql stable security definer set search_path = '''' as %L',
                 E'\n  select m from (' || body || E') as maintenance_filter (m)\n  where m <> ''Maintenance'' or private.can(''maintenance'', ''view'')\n');
end $$;

revoke all on ops.maintenance_masters, ops.maintenance_invoices, ops.maintenance_invoice_items, ops.maintenance_attachments,
  ops.maintenance_storage_purges from public, anon, authenticated;
grant all on ops.maintenance_masters, ops.maintenance_invoices, ops.maintenance_invoice_items, ops.maintenance_attachments,
  ops.maintenance_storage_purges to service_role;
grant select, insert, update on ops.maintenance_masters to authenticated; -- no delete: archive
grant select, insert, update, delete on ops.maintenance_invoices, ops.maintenance_invoice_items, ops.maintenance_attachments to authenticated;
grant select on ops.maintenance_storage_purges to authenticated; -- changed only by the triggers and the cleanup functions
alter table ops.maintenance_masters enable row level security;
alter table ops.maintenance_invoices enable row level security;
alter table ops.maintenance_invoice_items enable row level security;
alter table ops.maintenance_attachments enable row level security;
alter table ops.maintenance_storage_purges enable row level security;

create policy "Read maintenance lists" on ops.maintenance_masters for select to authenticated using ((select private.can('maintenance', 'view')));
create policy "Add maintenance list entries" on ops.maintenance_masters for insert to authenticated with check ((select private.can('maintenance', 'create')));
create policy "Edit maintenance list entries" on ops.maintenance_masters for update to authenticated
  using ((select private.can('maintenance', 'edit'))) with check ((select private.can('maintenance', 'edit')));

create policy "Read maintenance invoices" on ops.maintenance_invoices for select to authenticated using ((select private.can('maintenance', 'view')));
create policy "Add maintenance invoices" on ops.maintenance_invoices for insert to authenticated
  with check ((select private.can('maintenance', 'create')) and private.month_open(date));
-- Edit, archive and restore: `edit`, on the old and the new month.
create policy "Edit maintenance invoices" on ops.maintenance_invoices for update to authenticated
  using ((select private.can('maintenance', 'edit')) and private.month_open(date))
  with check ((select private.can('maintenance', 'edit')) and private.month_open(date));
create policy "Delete maintenance invoices" on ops.maintenance_invoices for delete to authenticated
  using ((select private.can('maintenance', 'delete')) and private.month_open(date));

-- Items follow their invoice's month (an edit that moves the invoice's date is checked on both months).
create policy "Read maintenance items" on ops.maintenance_invoice_items for select to authenticated using ((select private.can('maintenance', 'view')));
create policy "Add maintenance items" on ops.maintenance_invoice_items for insert to authenticated
  with check (((select private.can('maintenance', 'create')) or (select private.can('maintenance', 'edit')))
              and exists (select 1 from ops.maintenance_invoices i where i.id = invoice_id and private.month_open(i.date)));
create policy "Edit maintenance items" on ops.maintenance_invoice_items for update to authenticated
  using ((select private.can('maintenance', 'edit')) and exists (select 1 from ops.maintenance_invoices i where i.id = invoice_id and private.month_open(i.date)))
  with check ((select private.can('maintenance', 'edit')) and exists (select 1 from ops.maintenance_invoices i where i.id = invoice_id and private.month_open(i.date)));
create policy "Delete maintenance items" on ops.maintenance_invoice_items for delete to authenticated
  using (((select private.can('maintenance', 'delete')) or (select private.can('maintenance', 'edit')))
         and exists (select 1 from ops.maintenance_invoices i where i.id = invoice_id and private.month_open(i.date)));

-- Attachments: a session adds its own PENDING upload and completes only its own; removal is permanent deletion.
create policy "Read maintenance attachments" on ops.maintenance_attachments for select to authenticated using ((select private.can('maintenance', 'view')));
create policy "Add maintenance attachments" on ops.maintenance_attachments for insert to authenticated
  with check (((select private.can('maintenance', 'create')) or (select private.can('maintenance', 'edit')))
              and uploaded_by = (select private.current_profile_id()) and uploaded_by_role = (select private.erp_role()) and status = 'PENDING'
              and exists (select 1 from ops.maintenance_invoices i where i.id = invoice_id and private.month_open(i.date)));
create policy "Complete own maintenance uploads" on ops.maintenance_attachments for update to authenticated
  using (((select private.can('maintenance', 'create')) or (select private.can('maintenance', 'edit')))
         and uploaded_by = (select private.current_profile_id()) and status = 'PENDING')
  with check (uploaded_by = (select private.current_profile_id()) and status = 'STORED'
              and exists (select 1 from ops.maintenance_invoices i where i.id = invoice_id and private.month_open(i.date)));
create policy "Delete maintenance attachments" on ops.maintenance_attachments for delete to authenticated
  using ((select private.can('maintenance', 'delete'))
         and exists (select 1 from ops.maintenance_invoices i where i.id = invoice_id and private.month_open(i.date)));

-- The cleanup queue: read by those who may delete Maintenance files (`delete`: Dev only today).
create policy "Read maintenance file cleanup" on ops.maintenance_storage_purges for select to authenticated
  using ((select private.can('maintenance', 'delete')));

commit;
