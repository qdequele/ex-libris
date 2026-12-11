-- Phase 1 hardening, after the security review of the Phase 1 backend.
--
-- 1. Copies and custom books carry bounded, well-formed values, and signed-in users cannot set
--    server-owned columns (ids, timestamps, authors of a row): a hand-made row can no longer
--    poison the library sync. The library documents are built row by row, and the drain moves a
--    copy whose document cannot be built or validated to `private.library_outbox_dead`.
-- 2. A household whose last member with an account disappears (account deletion) is deleted,
--    with its copies, custom books and managed profiles; the copy deletions reach Meilisearch
--    through the outbox.
-- 3. Statuses and reviews cannot be moved to another member or work by an update.
-- 4. A private review is only readable by the users who can act as its member, and does not
--    count in the household average rating.
-- 5. Deleting a custom book deletes the statuses and reviews of its work; the active household
--    cannot be cleared.
-- 6. A pg_cron job wakes the drain every minute while the outbox holds claimable rows (a drain
--    that failed is retried without waiting for another write). Skipped when pg_cron is missing.

-- ---------------------------------------------------------------------------------------------
-- 1. Constraints on user-written values
-- ---------------------------------------------------------------------------------------------

-- A one-dimensional text array without nulls, at most `p_max_items` values of at most
-- `p_max_length` characters.
create function private.is_valid_text_list(p_values text[], p_max_items integer, p_max_length integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_values is null or (
    coalesce(array_ndims(p_values), 1) = 1
    and cardinality(p_values) <= p_max_items
    and array_position(p_values, null) is null
    and not exists (select 1 from unnest(p_values) v where char_length(v) > p_max_length)
  );
$$;

revoke all on function private.is_valid_text_list(text[], integer, integer) from public;
grant execute on function private.is_valid_text_list(text[], integer, integer)
  to authenticated, service_role;

alter table public.copies
  add constraint copies_title_snapshot_length check (char_length(title_snapshot) <= 1000),
  add constraint copies_authors_snapshot_valid
    check (private.is_valid_text_list(authors_snapshot, 50, 300)),
  add constraint copies_cover_url_snapshot_length
    check (cover_url_snapshot is null or char_length(cover_url_snapshot) <= 2048),
  add constraint copies_ol_ids_length
    check (char_length(ol_work_id) <= 32 and char_length(ol_edition_id) <= 32),
  add constraint copies_timestamps_finite check (isfinite(created_at) and isfinite(updated_at));

alter table public.custom_books
  add constraint custom_books_title_length check (char_length(title) <= 1000),
  add constraint custom_books_authors_valid check (private.is_valid_text_list(authors, 50, 300)),
  add constraint custom_books_paths_length check (
    (cover_path is null or char_length(cover_path) <= 2048)
    and (spine_crop_path is null or char_length(spine_crop_path) <= 2048)
  ),
  add constraint custom_books_created_at_finite check (isfinite(created_at));

-- ---------------------------------------------------------------------------------------------
-- 1. Column privileges: server-owned columns are filled by defaults and triggers only
-- ---------------------------------------------------------------------------------------------
-- A table-level INSERT/UPDATE grant covers every column, so it is replaced by column grants.
-- `add_copy` and `set_read_status` run with the caller's rights and only write granted columns;
-- the other RPCs are security definer. A column added later to these tables is not writable by
-- `authenticated` until it is granted explicitly.

revoke insert, update on public.copies from authenticated;
grant insert (
  household_id, ol_work_id, ol_edition_id, isbn, custom_book_id, title_snapshot,
  authors_snapshot, cover_url_snapshot, location, status, added_via
) on public.copies to authenticated;
-- `household_id`: moving a copy to another household of the caller (RLS checks both sides).
grant update (
  household_id, ol_work_id, ol_edition_id, isbn, custom_book_id, title_snapshot,
  authors_snapshot, cover_url_snapshot, location, status
) on public.copies to authenticated;

revoke insert, update on public.custom_books from authenticated;
grant insert (household_id, title, authors, isbn, cover_path, spine_crop_path, source)
  on public.custom_books to authenticated;
grant update (title, authors, isbn, cover_path, spine_crop_path)
  on public.custom_books to authenticated;

-- A status or review is never moved to another member or work: delete it and write a new one.
revoke insert, update on public.reads from authenticated;
grant insert (member_id, work_key, status, finished_at) on public.reads to authenticated;
grant update (status, finished_at) on public.reads to authenticated;

revoke insert, update on public.reviews from authenticated;
grant insert (member_id, work_key, rating, comment, visibility) on public.reviews to authenticated;
grant update (rating, comment, visibility) on public.reviews to authenticated;

-- Households and members are created through RPCs; an owner may rename a household.
revoke insert, update on public.households from authenticated;
grant update (name) on public.households to authenticated;
revoke insert, update on public.household_members from authenticated;

-- Profiles are created by the sign-up trigger.
revoke insert, update on public.profiles from authenticated;
grant update (display_name, avatar_url, library_visibility, active_household_id)
  on public.profiles to authenticated;

-- scan_*: still evolving (Phase 2), so a trigger pins the server-owned columns instead of column
-- grants. Ids stay client-chosen on insert (an upload path may be built from them).
create function private.pin_server_columns() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_patch jsonb := '{}'::jsonb;
  v_column text;
begin
  -- Only direct writes of signed-in users (an RPC runs as its owner).
  if current_user <> 'authenticated' then
    return new;
  end if;
  foreach v_column in array tg_argv loop
    if tg_op = 'UPDATE' then
      v_patch := v_patch || jsonb_build_object(v_column, to_jsonb(old) -> v_column);
    elsif v_column = 'created_at' then
      v_patch := v_patch || jsonb_build_object(v_column, now());
    elsif v_column = 'created_by' then
      v_patch := v_patch || jsonb_build_object(v_column, (select auth.uid()));
    end if;
  end loop;
  return jsonb_populate_record(new, v_patch);
end;
$$;

revoke all on function private.pin_server_columns() from public;

create trigger scan_sessions_pin_server_columns before insert or update on public.scan_sessions
  for each row execute function private.pin_server_columns('id', 'created_by', 'created_at');
create trigger scan_photos_pin_server_columns before insert or update on public.scan_photos
  for each row execute function private.pin_server_columns('id', 'created_at');
create trigger scan_items_pin_server_columns before insert or update on public.scan_items
  for each row execute function private.pin_server_columns('id', 'created_at');

-- ---------------------------------------------------------------------------------------------
-- 2. A household without any member with an account is deleted
-- ---------------------------------------------------------------------------------------------
-- Fires for account deletions (auth.users -> household_members cascade) and for any later
-- "leave household". Deleting the household cascades to its copies, whose delete trigger
-- enqueues them: the drain then removes their documents from Meilisearch.

create function private.delete_household_without_users() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.user_id is not null and not exists (
    select 1 from public.household_members m
    where m.household_id = old.household_id and m.user_id is not null
  ) then
    delete from public.households h where h.id = old.household_id;
  end if;
  return null;
end;
$$;

revoke all on function private.delete_household_without_users() from public;

create trigger household_members_delete_orphan_household after delete on public.household_members
  for each row execute function private.delete_household_without_users();

-- Households already left without users by deleted accounts.
delete from public.households h
where not exists (
  select 1 from public.household_members m where m.household_id = h.id and m.user_id is not null
);

-- ---------------------------------------------------------------------------------------------
-- 4. Private reviews
-- ---------------------------------------------------------------------------------------------

drop policy reviews_select on public.reviews;
create policy reviews_select on public.reviews
  for select to authenticated
  using (
    private.can_read_member(member_id)
    and (visibility <> 'private' or private.can_write_member(member_id))
  );

-- ---------------------------------------------------------------------------------------------
-- 5. Custom book deletion, active household
-- ---------------------------------------------------------------------------------------------

-- The work of a custom book is the custom book itself: its statuses and reviews go with it.
create function private.delete_custom_book_statuses() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.reads r where r.work_key = 'custom:' || old.id::text;
  delete from public.reviews v where v.work_key = 'custom:' || old.id::text;
  return null;
end;
$$;

revoke all on function private.delete_custom_book_statuses() from public;

create trigger custom_books_delete_statuses after delete on public.custom_books
  for each row execute function private.delete_custom_book_statuses();

create or replace function public.set_active_household(p_household_id uuid) returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
begin
  if p_household_id is null then
    raise exception 'household_id_required' using errcode = '22023';
  end if;
  perform private.resolve_household(p_household_id);
  update public.profiles p set active_household_id = p_household_id
  where p.id = (select auth.uid())
  returning * into v_profile;
  return v_profile;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Library documents, built row by row
-- ---------------------------------------------------------------------------------------------

-- The `exlibris_library` document of one copy (null when the copy does not exist or is not
-- visible to the caller). Shape: LibraryDocSchema in packages/shared/src/library.ts.
create function private.library_document(p_copy_id uuid) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id,
    'household_id', c.household_id,
    'work_key', c.work_key,
    'ol_work_id', c.ol_work_id,
    'isbn', c.isbn,
    'title', c.title_snapshot,
    'authors', to_jsonb(c.authors_snapshot),
    'cover_url', c.cover_url_snapshot,
    'status', c.status,
    'location', c.location,
    'added_via', c.added_via,
    'created_at', floor(extract(epoch from c.created_at))::bigint,
    'read_by', coalesce(statuses.read_by, '[]'::jsonb),
    'reading_by', coalesce(statuses.reading_by, '[]'::jsonb),
    'to_read_by', coalesce(statuses.to_read_by, '[]'::jsonb),
    'rating_avg', ratings.rating_avg,
    -- Phase 3: name of the current borrower.
    'borrower_name', null
  )
  from public.copies c
  left join lateral (
    select
      jsonb_agg(r.member_id order by r.member_id) filter (where r.status = 'read') as read_by,
      jsonb_agg(r.member_id order by r.member_id) filter (where r.status = 'reading') as reading_by,
      jsonb_agg(r.member_id order by r.member_id) filter (where r.status = 'to_read') as to_read_by
    from public.reads r
    join public.household_members m on m.id = r.member_id
    where m.household_id = c.household_id and r.work_key = c.work_key
  ) statuses on true
  left join lateral (
    -- Private reviews are not shared with the household, not even as an average.
    select round(avg(v.rating), 2)::float8 as rating_avg
    from public.reviews v
    join public.household_members m on m.id = v.member_id
    where m.household_id = c.household_id
      and v.work_key = c.work_key
      and v.rating is not null
      and v.visibility <> 'private'
  ) ratings on true
  where c.id = p_copy_id;
$$;

-- One row per existing copy among `p_copy_ids` (missing ids are deleted copies): its document,
-- or the SQLSTATE of the error that prevented building it. One bad row never fails the others.
create function private.library_document_rows(p_copy_ids uuid[])
returns table (copy_id uuid, document jsonb, error text)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_copy_id uuid;
begin
  for v_copy_id in
    select c.id from public.copies c where c.id = any(p_copy_ids) order by c.id
  loop
    copy_id := v_copy_id;
    document := null;
    error := null;
    begin
      document := private.library_document(v_copy_id);
    exception when others then
      error := 'build_failed:' || sqlstate;
    end;
    return next;
  end loop;
end;
$$;

revoke all on function
  private.library_document(uuid),
  private.library_document_rows(uuid[])
from public;
grant execute on function
  private.library_document(uuid),
  private.library_document_rows(uuid[])
to authenticated, service_role;

-- Same contract as before (documents of the given copies the caller can see); a copy whose
-- document cannot be built is left out instead of failing the call.
create or replace function public.library_documents(p_copy_ids uuid[]) returns setof jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select r.document
  from private.library_document_rows(p_copy_ids) r
  where r.document is not null
  order by r.copy_id;
$$;

-- For the drain: the documents with, per copy, the build error if any.
create function public.sync_library_documents(p_copy_ids uuid[])
returns table (copy_id uuid, document jsonb, error text)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.copy_id, r.document, r.error from private.library_document_rows(p_copy_ids) r;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Dead letters of the drain
-- ---------------------------------------------------------------------------------------------

-- Copies whose document could not be built or validated. Not retried: a later change of the copy
-- enqueues it again. Inspect with `select * from private.library_outbox_dead order by id desc`.
create table private.library_outbox_dead (
  id bigint generated always as identity primary key,
  copy_id uuid not null,
  household_id uuid,
  -- An error code (`build_failed:<sqlstate>`, `invalid_document:<path> <issue>`), never content.
  reason text not null,
  enqueued_at timestamptz not null,
  dead_at timestamptz not null default now()
);

create index library_outbox_dead_copy_id_idx on private.library_outbox_dead (copy_id);

alter table private.library_outbox_dead enable row level security;
revoke all on private.library_outbox_dead from public, anon, authenticated;

-- Moves the rows of the given copies out of a claim into the dead letters.
-- `p_entries`: [{ "copy_id": uuid, "reason": text }]. Returns the number of copies moved.
create function public.sync_library_dead_letter(p_claim_id uuid, p_entries jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  with entries as (
    select distinct on ((e ->> 'copy_id')::uuid)
      (e ->> 'copy_id')::uuid as copy_id,
      left(coalesce(nullif(e ->> 'reason', ''), 'unknown'), 500) as reason
    from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) e
  ),
  moved as (
    delete from private.library_outbox o
    using entries e
    where o.claim_id = p_claim_id and o.copy_id = e.copy_id
    returning o.copy_id, o.household_id, o.enqueued_at, e.reason
  )
  insert into private.library_outbox_dead (copy_id, household_id, reason, enqueued_at)
  select m.copy_id, (array_agg(m.household_id))[1], m.reason, min(m.enqueued_at)
  from moved m
  group by m.copy_id, m.reason;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function
  public.sync_library_documents(uuid[]),
  public.sync_library_dead_letter(uuid, jsonb)
from public, anon, authenticated;
grant execute on function
  public.sync_library_documents(uuid[]),
  public.sync_library_dead_letter(uuid, jsonb)
to service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. Retry: wake the drain every minute while rows are waiting
-- ---------------------------------------------------------------------------------------------

-- Posts to `sync-library` with the URL and secret stored in Vault. Never raises.
create function private.request_library_sync() returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  select s.decrypted_secret into v_url
  from vault.decrypted_secrets s where s.name = 'library_sync_url';
  select s.decrypted_secret into v_secret
  from vault.decrypted_secrets s where s.name = 'library_sync_secret';
  if v_url is null or v_secret is null then
    return;
  end if;

  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('source', 'trigger'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', v_secret
    ),
    timeout_milliseconds := 30000
  );
exception when others then
  raise warning 'request_library_sync: %', sqlerrm;
end;
$$;

-- Same behaviour as before: once per transaction that wrote to the outbox.
create or replace function private.wake_library_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('exlibris.library_sync_woken', true) = txid_current()::text then
    return null;
  end if;
  perform set_config('exlibris.library_sync_woken', txid_current()::text, true);
  perform private.request_library_sync();
  return null;
end;
$$;

-- Called by pg_cron: wakes the drain when rows are claimable (not held by a live lease).
create function private.wake_library_sync_if_pending() returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from private.library_outbox o
    where o.claimed_until is null or o.claimed_until <= now()
  ) then
    perform private.request_library_sync();
    return true;
  end if;
  return false;
end;
$$;

revoke all on function
  private.request_library_sync(),
  private.wake_library_sync_if_pending()
from public;

do $do$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron is not available: the library sync has no retry job';
    return;
  end if;
  begin
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule(
      'exlibris_library_sync_retry',
      '* * * * *',
      'select private.wake_library_sync_if_pending()'
    );
  exception when others then
    raise warning 'library sync retry job not scheduled: %', sqlerrm;
  end;
end
$do$;

notify pgrst, 'reload schema';
