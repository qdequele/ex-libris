-- Catalogue refresh: books added before the catalogue knew them, and covers that came later.
--
-- A daily job calls the `refresh-catalogue` Edge Function, which checks each copy at most once a
-- week (`private.catalogue_checks`):
--   - a catalogue copy without a cover gets the cover of its edition (its ISBN), else of the work's
--     best edition (`catalogue_set_cover`);
--   - a custom book whose ISBN is now in the catalogue is linked to that edition right away
--     (`catalogue_link_copy`, decided by the user on 2026-12-13);
--   - a custom book whose title and author now match a catalogue work gets a suggestion
--     (`catalogue_suggestions`), which a member accepts (`accept_catalogue_suggestion`) or dismisses.
--
-- Linking moves everything keyed by the work (`custom:<id>` → `ol:<work>`): reading statuses,
-- reviews, loans, declined borrow requests. A user's own cover photo (Storage path) is kept. The
-- custom book row stays (its Storage files and the copies' history point to it).

-- ---------------------------------------------------------------------------------------------
-- When each copy was last checked. Outside `copies`, whose updates resync the library index.
-- ---------------------------------------------------------------------------------------------

create table private.catalogue_checks (
  copy_id uuid primary key references public.copies (id) on delete cascade,
  checked_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------
-- Suggestions: a catalogue work that matches a custom book by title and author
-- ---------------------------------------------------------------------------------------------

create table public.catalogue_suggestions (
  copy_id uuid primary key references public.copies (id) on delete cascade,
  ol_work_id text not null check (ol_work_id ~ '^OL[0-9]+W$'),
  ol_edition_id text check (ol_edition_id ~ '^OL[0-9]+M$'),
  isbn text check (isbn ~ '^97[89][0-9]{10}$'),
  title text not null check (char_length(btrim(title)) between 1 and 500),
  authors text[] not null default '{}',
  cover_url text,
  created_at timestamptz not null default now(),
  -- Set when a member says no: the same work is not suggested again for this copy.
  dismissed_at timestamptz
);

alter table public.catalogue_suggestions enable row level security;

create policy catalogue_suggestions_select on public.catalogue_suggestions
  for select to authenticated
  using (exists (
    select 1 from public.copies c
    where c.id = copy_id and private.is_household_member(c.household_id)
  ));

revoke all on public.catalogue_suggestions from anon, authenticated;
grant select on public.catalogue_suggestions to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Linking a custom book to the catalogue
-- ---------------------------------------------------------------------------------------------

-- Links every copy of the custom book of `p_copy_id` to the catalogue edition, and moves what is
-- keyed by the work. Returns the number of copies linked (0 when the copy is no longer custom).
create function private.link_copy_to_catalogue(
  p_copy_id uuid,
  p_ol_work_id text,
  p_ol_edition_id text,
  p_isbn text,
  p_title text,
  p_authors text[],
  p_cover_url text
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_custom_book_id uuid;
  v_old_key text;
  v_new_key text := 'ol:' || p_ol_work_id;
  v_copy_ids uuid[];
begin
  select c.custom_book_id into v_custom_book_id
  from public.copies c where c.id = p_copy_id for update;
  if v_custom_book_id is null then
    return 0;
  end if;
  v_old_key := 'custom:' || v_custom_book_id::text;
  v_copy_ids := array(
    select c.id from public.copies c where c.custom_book_id = v_custom_book_id for update
  );

  -- The copies first: the review snapshots below are taken from them.
  update public.copies c
  set ol_work_id = p_ol_work_id,
      ol_edition_id = p_ol_edition_id,
      isbn = coalesce(p_isbn, c.isbn),
      custom_book_id = null,
      title_snapshot = p_title,
      authors_snapshot = coalesce(p_authors, '{}'),
      -- The user's own photo stays; otherwise the catalogue cover (or the previous one).
      cover_url_snapshot = case
        when private.is_storage_path(c.cover_url_snapshot) then c.cover_url_snapshot
        else coalesce(p_cover_url, c.cover_url_snapshot)
      end
  where c.id = any(v_copy_ids);
  delete from public.catalogue_suggestions s where s.copy_id = any(v_copy_ids);

  -- Reading statuses: a member who already has one for the catalogue work keeps the furthest.
  update public.reads n
  set status = case
        when array_position(array['to_read', 'reading', 'read'], o.status)
          > array_position(array['to_read', 'reading', 'read'], n.status) then o.status
        else n.status
      end,
      finished_at = coalesce(n.finished_at, o.finished_at)
  from public.reads o
  where o.work_key = v_old_key and n.work_key = v_new_key and n.member_id = o.member_id;
  delete from public.reads o
  where o.work_key = v_old_key
    and exists (select 1 from public.reads n where n.member_id = o.member_id and n.work_key = v_new_key);
  update public.reads set work_key = v_new_key where work_key = v_old_key;

  -- Reviews: a member's existing review of the catalogue work wins. The snapshot is taken again
  -- from the linked copy (`reviews_fill_snapshot`).
  delete from public.reviews o
  where o.work_key = v_old_key
    and exists (
      select 1 from public.reviews n where n.member_id = o.member_id and n.work_key = v_new_key
    );
  update public.reviews
  set work_key = v_new_key, title_snapshot = null, authors_snapshot = '{}', cover_url_snapshot = null
  where work_key = v_old_key;

  update public.loans set work_key = v_new_key where work_key = v_old_key;

  delete from private.loan_request_declines o
  where o.work_key = v_old_key
    and exists (
      select 1 from private.loan_request_declines n
      where n.user_id = o.user_id and n.household_id = o.household_id and n.work_key = v_new_key
    );
  update private.loan_request_declines set work_key = v_new_key where work_key = v_old_key;

  return cardinality(v_copy_ids);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Called by the Edge Function (service role)
-- ---------------------------------------------------------------------------------------------

-- Copies due for a check (never checked, or more than `p_days` days ago): custom books, and
-- catalogue copies without a cover. Marks them checked now, so a failed run retries next time.
create function public.catalogue_refresh_claim(p_limit integer default 200, p_days integer default 7)
returns table (
  copy_id uuid,
  ol_work_id text,
  isbn text,
  title text,
  authors text[],
  custom boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  return query
  with due as (
    select c.id, c.ol_work_id, coalesce(c.isbn, b.isbn) as isbn, c.title_snapshot, c.authors_snapshot,
      c.custom_book_id is not null as custom
    from public.copies c
    left join public.custom_books b on b.id = c.custom_book_id
    left join private.catalogue_checks k on k.copy_id = c.id
    where (c.custom_book_id is not null or c.cover_url_snapshot is null)
      and c.status <> 'given_away'
      and (k.checked_at is null or k.checked_at < now() - make_interval(days => p_days))
    order by k.checked_at nulls first, c.created_at
    limit least(greatest(p_limit, 1), 1000)
  ),
  marked as (
    insert into private.catalogue_checks as k (copy_id, checked_at)
    select d.id, now() from due d
    on conflict (copy_id) do update set checked_at = excluded.checked_at
  )
  select d.id, d.ol_work_id, d.isbn, d.title_snapshot, d.authors_snapshot, d.custom from due d;
end;
$$;

-- A catalogue copy without a cover gets one (also its open loans, which show it to the borrower).
create function public.catalogue_set_cover(p_copy_id uuid, p_cover_url text) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if private.public_cover(p_cover_url) is null then
    raise exception 'invalid_cover_url' using errcode = '22023';
  end if;
  update public.copies c set cover_url_snapshot = p_cover_url
  where c.id = p_copy_id and c.cover_url_snapshot is null and c.ol_work_id is not null;
  get diagnostics v_count = row_count;
  if v_count > 0 then
    update public.loans l set cover_url_snapshot = p_cover_url
    where l.copy_id = p_copy_id and l.cover_url_snapshot is null
      and l.status in ('pending', 'active');
  end if;
  return v_count > 0;
end;
$$;

-- A custom book whose ISBN is in the catalogue: linked right away.
create function public.catalogue_link_copy(
  p_copy_id uuid,
  p_ol_work_id text,
  p_ol_edition_id text,
  p_isbn text,
  p_title text,
  p_authors text[],
  p_cover_url text
) returns integer
language sql
security definer
set search_path = ''
as $$
  select private.link_copy_to_catalogue(
    p_copy_id, p_ol_work_id, p_ol_edition_id, p_isbn, p_title, p_authors,
    private.public_cover(p_cover_url));
$$;

-- A custom book that matches a catalogue work by title and author: a suggestion, unless a member
-- already dismissed that work for this copy. Returns whether a suggestion is now waiting.
create function public.catalogue_suggest(
  p_copy_id uuid,
  p_ol_work_id text,
  p_ol_edition_id text,
  p_isbn text,
  p_title text,
  p_authors text[],
  p_cover_url text
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.copies c where c.id = p_copy_id and c.custom_book_id is not null
  ) then
    return false;
  end if;
  insert into public.catalogue_suggestions as s
    (copy_id, ol_work_id, ol_edition_id, isbn, title, authors, cover_url)
  values (p_copy_id, p_ol_work_id, p_ol_edition_id, p_isbn, p_title, coalesce(p_authors, '{}'),
    private.public_cover(p_cover_url))
  on conflict (copy_id) do update
    set ol_work_id = excluded.ol_work_id, ol_edition_id = excluded.ol_edition_id,
      isbn = excluded.isbn, title = excluded.title, authors = excluded.authors,
      cover_url = excluded.cover_url, created_at = now(), dismissed_at = null
    where s.dismissed_at is null or s.ol_work_id is distinct from excluded.ol_work_id;
  return exists (
    select 1 from public.catalogue_suggestions s
    where s.copy_id = p_copy_id and s.dismissed_at is null
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Called by the app
-- ---------------------------------------------------------------------------------------------

-- A member says yes: the copy (and the other copies of the same custom book) join the catalogue.
create function public.accept_catalogue_suggestion(p_copy_id uuid) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_suggestion public.catalogue_suggestions;
begin
  if not exists (
    select 1 from public.copies c
    where c.id = p_copy_id and private.is_household_member(c.household_id)
  ) then
    raise exception 'copy_not_found' using errcode = 'P0002';
  end if;
  select * into v_suggestion from public.catalogue_suggestions s
  where s.copy_id = p_copy_id and s.dismissed_at is null;
  if not found then
    raise exception 'suggestion_not_found' using errcode = 'P0002';
  end if;
  return private.link_copy_to_catalogue(
    p_copy_id, v_suggestion.ol_work_id, v_suggestion.ol_edition_id, v_suggestion.isbn,
    v_suggestion.title, v_suggestion.authors, v_suggestion.cover_url);
end;
$$;

-- A member says no: the copy stays custom and this work is not suggested again.
create function public.dismiss_catalogue_suggestion(p_copy_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.copies c
    where c.id = p_copy_id and private.is_household_member(c.household_id)
  ) then
    raise exception 'copy_not_found' using errcode = 'P0002';
  end if;
  update public.catalogue_suggestions s set dismissed_at = now()
  where s.copy_id = p_copy_id and s.dismissed_at is null;
end;
$$;

revoke all on function
  private.link_copy_to_catalogue(uuid, text, text, text, text, text[], text),
  public.catalogue_refresh_claim(integer, integer),
  public.catalogue_set_cover(uuid, text),
  public.catalogue_link_copy(uuid, text, text, text, text, text[], text),
  public.catalogue_suggest(uuid, text, text, text, text, text[], text),
  public.accept_catalogue_suggestion(uuid),
  public.dismiss_catalogue_suggestion(uuid)
from public, anon, authenticated;

grant execute on function
  public.catalogue_refresh_claim(integer, integer),
  public.catalogue_set_cover(uuid, text),
  public.catalogue_link_copy(uuid, text, text, text, text, text[], text),
  public.catalogue_suggest(uuid, text, text, text, text, text[], text)
to service_role;

grant execute on function
  public.accept_catalogue_suggestion(uuid),
  public.dismiss_catalogue_suggestion(uuid)
to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Daily job. Same URL and secret as the library sync: the function sits next to `sync-library`.
-- ---------------------------------------------------------------------------------------------

create function private.request_catalogue_refresh() returns void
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
    url := regexp_replace(v_url, '/sync-library/?$', '/refresh-catalogue'),
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', v_secret),
    timeout_milliseconds := 120000
  );
exception when others then
  raise warning 'request_catalogue_refresh: %', sqlerrm;
end;
$$;

revoke all on function private.request_catalogue_refresh() from public;

do $do$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not available: the catalogue refresh has no daily job';
    return;
  end if;
  begin
    perform cron.schedule(
      'exlibris_catalogue_refresh',
      '17 3 * * *',
      'select private.request_catalogue_refresh()'
    );
  exception when others then
    raise warning 'catalogue refresh job not scheduled: %', sqlerrm;
  end;
end
$do$;

notify pgrst, 'reload schema';
