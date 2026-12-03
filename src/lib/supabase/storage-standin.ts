/**
 * A stand-in for Supabase Storage's tables in the offline database checks (PGlite / a local PostgreSQL), which have no
 * Storage service. Only what the Maintenance migrations use: storage.buckets (with the size / type settings) and
 * storage.objects (row level security on, metadata.size / metadata.mimetype as the Storage API records them), and
 * Supabase's delete protection — a direct SQL DELETE on either table is refused unless the Storage API's own setting
 * (storage.allow_delete_query) is on, as on a real project. Run after the anon / authenticated / service_role roles exist.
 */
export const STORAGE_STANDIN = `
  create schema storage;
  create table storage.buckets (
    id text primary key, name text not null, owner uuid, public boolean default false, file_size_limit bigint, allowed_mime_types text[],
    created_at timestamptz default now(), updated_at timestamptz default now());
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text, owner uuid, metadata jsonb,
    created_at timestamptz default now(), updated_at timestamptz default now(), unique (bucket_id, name));
  alter table storage.buckets enable row level security;
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to authenticated;
  grant select on storage.buckets to authenticated;
  create function storage.protect_delete() returns trigger language plpgsql as $$
  begin
    if coalesce(current_setting('storage.allow_delete_query', true), '') <> 'true' then
      raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.' using errcode = '42501';
    end if;
    return null;
  end $$;
  create trigger protect_objects_delete before delete on storage.objects for each statement execute function storage.protect_delete();
  create trigger protect_buckets_delete before delete on storage.buckets for each statement execute function storage.protect_delete();
`
