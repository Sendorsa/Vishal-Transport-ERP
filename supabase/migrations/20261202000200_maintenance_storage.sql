-- Vehicle Service → Maintenance, part 2 (owner, 2 Dec 2026): the private Storage bucket for maintenance bills, its access
-- rules, and the functions that expire unfinished uploads and remove queued files. Run ONCE in the Supabase Dashboard →
-- SQL Editor as one script, right after 20261202000100_maintenance_schema.sql; then
-- supabase/scripts/production-readonly/36-maintenance-post-apply.sql (every CHECK OK). It opens its own transaction: any
-- error — or a guard below — changes nothing.
--
-- Bucket `maintenance-bills`: private (no public URL), 10 MB per file, JPG / PNG / PDF only — Storage itself refuses
-- anything else. Object names are `invoices/{invoice_id}/{attachment_id}.{ext}`, built from ids (never the original file
-- name), and every object must belong to an attachment row (ops.maintenance_attachments). Who passes (owner, 4 Dec
-- 2026): Dev, the Owner, the Employee and EMP 1 read and upload; only the Owner and Dev delete; the AdBlue profiles nothing.
--   read     — Maintenance `view`, and the attachment is STORED (or your own upload still PENDING); a role with
--              Maintenance `delete` also sees a file queued for removal (the Storage API reads before it deletes).
--              Signed links need this.
--   upload   — Maintenance `create` or `edit`: only your own PENDING attachment's path, within 24 h, on an invoice in an
--              open month. Never overwritten (no UPDATE rule; uploads use upsert: false).
--   delete   — Maintenance `delete` only (private.can(…, 'delete'): the Owner and Dev; never the Employee or EMP 1), and
--              only a file that is queued for removal (ops.maintenance_storage_purges) and that no live attachment uses.
--              So no one removes a live file, and no role without `delete` removes any — not through the app, the
--              Storage API or SQL.
-- Files are removed ONLY through the Storage API (Supabase blocks SQL deletes from storage tables): the app claims due
-- queue rows (maintenance_purge_claim), calls Storage remove(), then reports each (maintenance_purge_finish) — a row is
-- completed only once the object is confirmed gone — and only when the database can really see storage.objects
-- (private.maintenance_storage_readable; this migration refuses to run otherwise); failures are retried with backoff
-- (2^attempts minutes, ≤ 24 h).
-- Only a deletion (of a bill or of one attachment) or an expired upload queues a file.
--
-- Additive: one bucket row, three policies on storage.objects, six functions. Rollback:
-- supabase/scripts/14-rollback-maintenance.sql (the empty bucket is then deleted in the Dashboard / Storage API).

begin;

do $$
begin
  if to_regclass('ops.maintenance_attachments') is null or to_regclass('ops.maintenance_storage_purges') is null
     or to_regprocedure('private.maintenance_attachment_guard()') is null or to_regprocedure('private.maintenance_storage_readable()') is null then
    raise exception 'Maintenance storage migration stopped: apply 20261202000100_maintenance_schema.sql first. Nothing was changed.';
  end if;
  -- The cleanup functions below decide "the file is gone" from storage.objects as the role running this (their owner):
  -- it must read the table past its row level security, or an existing file would look deleted (review, 3 Dec 2026).
  if not private.maintenance_storage_readable() then
    raise exception 'Maintenance storage migration stopped: the role running it (%) can''t read storage.objects / storage.buckets past their row level security (needs SELECT and superuser or BYPASSRLS). Nothing was changed.', current_user;
  end if;
  if exists (select 1 from storage.buckets where id = 'maintenance-bills')
     or exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname ilike 'maintenance%')
     or to_regprocedure('private.maintenance_object_ok(text,text)') is not null
     or to_regprocedure('private.maintenance_purge_claim(integer)') is not null then
    raise exception 'Maintenance storage migration stopped: it is already applied (fully or partly). Nothing was changed.';
  end if;
  if exists (select col from unnest(array['id', 'name', 'public', 'file_size_limit', 'allowed_mime_types']) col
             where not exists (select 1 from pg_attribute a where a.attrelid = 'storage.buckets'::regclass and a.attname = col and not a.attisdropped))
     or not exists (select 1 from pg_class where oid = 'storage.objects'::regclass and relrowsecurity) then
    raise exception 'Maintenance storage migration stopped: storage.buckets lacks a setting column, or row level security is off on storage.objects. Nothing was changed.';
  end if;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('maintenance-bills', 'maintenance-bills', false, 10485760, array['image/jpeg', 'image/png', 'application/pdf']);

/* ------------------------------------------------------------------ access rules on storage.objects */

create function private.maintenance_object_ok(p_name text, p_op text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case p_op
    when 'read' then
      ((select private.can('maintenance', 'view')) and exists (
         select 1 from ops.maintenance_attachments a
         where a.storage_path = p_name and (a.status = 'STORED' or (a.status = 'PENDING' and a.uploaded_by = private.current_profile_id()))))
      or ((select private.can('maintenance', 'delete'))
          and exists (select 1 from ops.maintenance_storage_purges q where q.storage_path = p_name and q.completed_at is null))
    when 'write' then
      ((select private.can('maintenance', 'create')) or (select private.can('maintenance', 'edit'))) and exists (
        select 1 from ops.maintenance_attachments a join ops.maintenance_invoices i on i.id = a.invoice_id
        where a.storage_path = p_name and a.status = 'PENDING' and a.uploaded_by = private.current_profile_id()
          and a.created_at > now() - interval '24 hours' and private.month_open(i.date))
    when 'delete' then
      (select private.can('maintenance', 'delete'))
      and exists (select 1 from ops.maintenance_storage_purges q where q.storage_path = p_name and q.completed_at is null)
      and not exists (select 1 from ops.maintenance_attachments a where a.storage_path = p_name and a.status in ('PENDING', 'STORED'))
    else false end
$$;
revoke all on function private.maintenance_object_ok(text, text) from public, anon;
grant execute on function private.maintenance_object_ok(text, text) to authenticated;

create policy "Maintenance bills: read" on storage.objects for select to authenticated
  using (bucket_id = 'maintenance-bills' and private.maintenance_object_ok(name, 'read'));
create policy "Maintenance bills: upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'maintenance-bills' and private.maintenance_object_ok(name, 'write'));
create policy "Maintenance bills: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'maintenance-bills' and private.maintenance_object_ok(name, 'delete'));
-- No UPDATE rule: a stored bill is never overwritten or moved.

/* ------------------------------------------------------------------ unfinished uploads and the file-cleanup queue */

-- Uploads still PENDING after 24 hours become EXPIRED (each with a SYSTEM audit event; the trigger queues the file).
-- Safe to run any time, by anyone with Maintenance `view` (the app runs it with every cleanup pass).
create function private.maintenance_expire_pending() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  if not private.can('maintenance', 'view') then
    raise exception 'Maintenance access is required.' using errcode = 'insufficient_privilege';
  end if;
  with expired as (
    update ops.maintenance_attachments set status = 'EXPIRED'
    where status = 'PENDING' and created_at <= clock_timestamp() - interval '24 hours'
    returning *
  ), events as (
    insert into audit.events (actor_kind, action, module, record_type, record_id, label, after, changes, note)
    select 'SYSTEM', 'UPDATED', 'Maintenance', 'Maintenance attachment', x.id, x.file_name, to_jsonb(x),
           jsonb_build_array(jsonb_build_object('field', 'status', 'before', 'PENDING', 'after', 'EXPIRED')),
           'Upload not completed within 24 hours — the file is queued for removal'
    from expired x
    returning 1
  )
  select count(*) into n from events;
  return n;
end $$;

-- Claims up to p_limit due queue rows for 2 minutes (a crashed run is picked up again after that). Maintenance `delete`.
create function private.maintenance_purge_claim(p_limit integer default 10) returns table (id bigint, storage_path text)
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can('maintenance', 'delete') then
    raise exception 'Your role can''t remove maintenance files.' using errcode = 'insufficient_privilege';
  end if;
  return query
  with due as (
    select q.id from ops.maintenance_storage_purges q
    where q.completed_at is null and q.next_attempt_at <= clock_timestamp() and (q.claimed_until is null or q.claimed_until < clock_timestamp())
    order by q.next_attempt_at, q.id
    limit greatest(1, least(coalesce(p_limit, 10), 50))
    for update skip locked
  )
  update ops.maintenance_storage_purges q
  set claimed_until = clock_timestamp() + interval '2 minutes', attempts = q.attempts + 1, last_attempt_at = clock_timestamp()
  from due where q.id = due.id
  returning q.id, q.storage_path;
end $$;

-- Reports one claimed row after the Storage API call. Completed only when the object is no longer in the bucket;
-- otherwise the error is kept and the row retried after 2^attempts minutes (at most 24 h). Repeating it is harmless.
create function private.maintenance_purge_finish(p_id bigint, p_error text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  q ops.maintenance_storage_purges;
begin
  if not private.can('maintenance', 'delete') then
    raise exception 'Your role can''t remove maintenance files.' using errcode = 'insufficient_privilege';
  end if;
  select * into q from ops.maintenance_storage_purges where id = p_id for update;
  if not found then
    raise exception 'No queued maintenance file %.', p_id using errcode = 'no_data_found';
  end if;
  if q.completed_at is not null then
    return 'completed';
  end if;
  -- "Gone" is believed only from a full view of Storage: the owner reads it past row level security, and the bucket row
  -- itself is visible. Otherwise the row is never completed (an error, the claim kept for its 2 minutes).
  if not private.maintenance_storage_readable() or not exists (select 1 from storage.buckets b where b.id = q.bucket_id) then
    raise exception 'The removal of % can''t be verified: the database can''t read Supabase Storage. The file stays queued.', q.storage_path
      using errcode = 'insufficient_privilege';
  end if;
  if p_error is null and not exists (select 1 from storage.objects o where o.bucket_id = q.bucket_id and o.name = q.storage_path) then
    update ops.maintenance_storage_purges set completed_at = clock_timestamp(), claimed_until = null, last_error = null where id = p_id;
    return 'completed';
  end if;
  update ops.maintenance_storage_purges
  set last_error = left(coalesce(p_error, 'The file is still in storage'), 500), claimed_until = null,
      next_attempt_at = clock_timestamp() + least(interval '1 minute' * power(2, least(q.attempts, 11)), interval '24 hours')
  where id = p_id;
  return 'retry';
end $$;

-- "Retry now" for failed rows (Maintenance `delete`).
create function private.maintenance_purge_retry(p_ids bigint[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  if not private.can('maintenance', 'delete') then
    raise exception 'Your role can''t remove maintenance files.' using errcode = 'insufficient_privilege';
  end if;
  update ops.maintenance_storage_purges set next_attempt_at = clock_timestamp(), claimed_until = null
  where id = any (p_ids) and completed_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

-- Reconciliation (Maintenance `delete`): a file in the bucket for more than 24 hours that no live attachment uses and that
-- isn't queued yet is queued (e.g. an upload whose row was rolled back).
create function private.maintenance_enqueue_orphans() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  if not private.can('maintenance', 'delete') then
    raise exception 'Your role can''t remove maintenance files.' using errcode = 'insufficient_privilege';
  end if;
  if not private.maintenance_storage_readable() then
    raise exception 'Orphan files can''t be listed: the database can''t read Supabase Storage.' using errcode = 'insufficient_privilege';
  end if;
  insert into ops.maintenance_storage_purges (storage_path, attachment_id, invoice_id, reason, requested_by)
  select o.name, coalesce(nullif(split_part(split_part(o.name, '/', 3), '.', 1), ''), '?'), coalesce(nullif(split_part(o.name, '/', 2), ''), '?'),
         'Orphan file found by reconciliation', private.current_profile_id()
  from storage.objects o
  where o.bucket_id = 'maintenance-bills' and o.created_at <= clock_timestamp() - interval '24 hours'
    and not exists (select 1 from ops.maintenance_attachments a where a.storage_path = o.name and a.status in ('PENDING', 'STORED'))
    and not exists (select 1 from ops.maintenance_storage_purges q where q.storage_path = o.name and q.completed_at is null)
  on conflict (storage_path) where completed_at is null do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function private.maintenance_expire_pending(), private.maintenance_purge_claim(integer), private.maintenance_purge_finish(bigint, text),
  private.maintenance_purge_retry(bigint[]), private.maintenance_enqueue_orphans()
from public, anon;
grant execute on function private.maintenance_expire_pending(), private.maintenance_purge_claim(integer), private.maintenance_purge_finish(bigint, text),
  private.maintenance_purge_retry(bigint[]), private.maintenance_enqueue_orphans()
to authenticated; -- each checks the caller's Maintenance permission itself

commit;
