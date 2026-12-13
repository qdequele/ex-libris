-- Reading lists (GitHub issue #9): named, ordered lists of works of a household, such as the
-- books of a reading club or every volume of a series.
--
-- A list holds works (`work_key`), not copies: a book of the club may not be on the shelves yet,
-- and two copies of one book count once. Whether the household has the book, and whether a
-- profile has read it, is worked out when the list is shown, from `copies` and `reads`.
--
-- Access: like copies, the members of the household read and write its lists. Friends do not see
-- them (a list shared with other households is for later).
--
-- Errors:
--   22023  invalid_reading_list_items, invalid_work_key
--   PT404  reading_list_not_found
--   PT429  too_many_reading_lists (200 per household), too_many_reading_list_items (1000 per list)

create table public.reading_lists (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  description text check (description is null or char_length(description) <= 500),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now() check (isfinite(created_at)),
  updated_at timestamptz not null default now() check (isfinite(updated_at))
);

create index reading_lists_household_id_idx on public.reading_lists (household_id);

create trigger reading_lists_touch_updated_at before update on public.reading_lists
  for each row execute function private.touch_updated_at();

create table public.reading_list_items (
  list_id uuid not null references public.reading_lists (id) on delete cascade,
  work_key text not null check (private.is_valid_work_key(work_key)),
  -- Snapshot of the book, so a list shows it without the catalogue or a copy.
  title_snapshot text not null check (char_length(btrim(title_snapshot)) between 1 and 500),
  authors_snapshot text[] not null default '{}'
    check (private.is_valid_text_list(authors_snapshot, 50, 300)),
  cover_url_snapshot text check (cover_url_snapshot is null or char_length(cover_url_snapshot) <= 2048),
  added_by uuid default auth.uid() references auth.users (id) on delete set null,
  -- A list has no order of its own: the app shows it A to Z or by this date, latest first.
  added_at timestamptz not null default now() check (isfinite(added_at)),
  primary key (list_id, work_key)
);

create index reading_list_items_work_key_idx on public.reading_list_items (work_key);

-- ---------------------------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------------------------

create function private.can_access_reading_list(p_list_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.reading_lists l
    join public.household_members me
      on me.household_id = l.household_id and me.user_id = (select auth.uid())
    where l.id = p_list_id
  );
$$;

revoke all on function private.can_access_reading_list(uuid) from public;
grant execute on function private.can_access_reading_list(uuid) to authenticated, service_role;

alter table public.reading_lists enable row level security;
alter table public.reading_list_items enable row level security;

create policy reading_lists_all on public.reading_lists
  for all to authenticated
  using (private.is_household_member(household_id))
  with check (private.is_household_member(household_id));

create policy reading_list_items_all on public.reading_list_items
  for all to authenticated
  using (private.can_access_reading_list(list_id))
  with check (private.can_access_reading_list(list_id));

-- Column privileges, as for copies: server-owned columns are filled by defaults only. A list is
-- never moved to another household, an item never to another list or work.
revoke all on public.reading_lists, public.reading_list_items from anon;
revoke insert, update on public.reading_lists, public.reading_list_items from authenticated;
grant insert (household_id, name, description) on public.reading_lists to authenticated;
grant update (name, description) on public.reading_lists to authenticated;
grant insert (list_id, work_key, title_snapshot, authors_snapshot, cover_url_snapshot)
  on public.reading_list_items to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Limits
-- ---------------------------------------------------------------------------------------------

create function private.check_reading_list_limits() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'reading_lists' then
    perform pg_advisory_xact_lock(hashtextextended('reading_lists:' || new.household_id::text, 0));
    if (select count(*) from public.reading_lists l where l.household_id = new.household_id) >= 200
    then
      raise exception 'too_many_reading_lists' using errcode = 'PT429';
    end if;
  else
    perform pg_advisory_xact_lock(hashtextextended('reading_list_items:' || new.list_id::text, 0));
    if (select count(*) from public.reading_list_items i where i.list_id = new.list_id) >= 1000 then
      raise exception 'too_many_reading_list_items' using errcode = 'PT429';
    end if;
  end if;
  return new;
end;
$$;

create trigger reading_lists_limit before insert on public.reading_lists
  for each row execute function private.check_reading_list_limits();
create trigger reading_list_items_limit before insert on public.reading_list_items
  for each row execute function private.check_reading_list_limits();

-- ---------------------------------------------------------------------------------------------
-- RPCs (security definer: they check the caller's access to the list themselves)
-- ---------------------------------------------------------------------------------------------

-- Adds books to a list; a book already in it keeps its date. `p_items`:
-- [{ "work_key", "title", "authors": [], "cover_url" }]. Returns the number of books added.
create function public.add_reading_list_items(p_list_id uuid, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_added integer;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  -- Locks the list against a concurrent delete.
  perform 1 from public.reading_lists l where l.id = p_list_id for update;
  if not found or not private.can_access_reading_list(p_list_id) then
    raise exception 'reading_list_not_found' using errcode = 'PT404';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 200 then
    raise exception 'invalid_reading_list_items' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where jsonb_typeof(e) <> 'object'
      or jsonb_typeof(coalesce(e -> 'authors', '[]'::jsonb)) <> 'array'
      or coalesce(btrim(e ->> 'title'), '') = ''
  ) then
    raise exception 'invalid_reading_list_items' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) e
    where not private.is_valid_work_key(coalesce(e ->> 'work_key', ''))
  ) then
    raise exception 'invalid_work_key' using errcode = '22023';
  end if;

  with incoming as (
    select distinct on (e.value ->> 'work_key')
      e.value ->> 'work_key' as work_key,
      btrim(e.value ->> 'title') as title,
      array(select jsonb_array_elements_text(coalesce(e.value -> 'authors', '[]'::jsonb)))
        as authors,
      nullif(btrim(coalesce(e.value ->> 'cover_url', '')), '') as cover_url
    from jsonb_array_elements(p_items) with ordinality e
    order by e.value ->> 'work_key', e.ordinality
  )
  insert into public.reading_list_items
    (list_id, work_key, title_snapshot, authors_snapshot, cover_url_snapshot)
  select p_list_id, n.work_key, n.title, n.authors, n.cover_url
  from incoming n
  where not exists (
    select 1 from public.reading_list_items i
    where i.list_id = p_list_id and i.work_key = n.work_key
  );
  get diagnostics v_added = row_count;

  update public.reading_lists l set updated_at = now() where l.id = p_list_id and v_added > 0;
  return v_added;
end;
$$;

revoke all on function public.add_reading_list_items(uuid, jsonb) from public, anon;
grant execute on function public.add_reading_list_items(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- A custom book linked to the catalogue: its lists follow it
-- ---------------------------------------------------------------------------------------------
-- `link_copy_to_catalogue` (and any later change of a copy's work) changes `copies.work_key`:
-- the lists of the household that held the old work now hold the new one, unless they already
-- did.
create function private.move_reading_list_work() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.work_key is not distinct from new.work_key or old.work_key not like 'custom:%' then
    return null;
  end if;
  delete from public.reading_list_items i
  using public.reading_lists l
  where i.list_id = l.id
    and l.household_id = new.household_id
    and i.work_key = old.work_key
    and exists (
      select 1 from public.reading_list_items j
      where j.list_id = i.list_id and j.work_key = new.work_key
    );
  update public.reading_list_items i
  set
    work_key = new.work_key,
    title_snapshot = new.title_snapshot,
    authors_snapshot = new.authors_snapshot,
    cover_url_snapshot = coalesce(new.cover_url_snapshot, i.cover_url_snapshot)
  from public.reading_lists l
  where i.list_id = l.id and l.household_id = new.household_id and i.work_key = old.work_key;
  return null;
end;
$$;

revoke all on function private.move_reading_list_work() from public;

create trigger copies_move_reading_list_work after update of ol_work_id, custom_book_id
  on public.copies
  for each row execute function private.move_reading_list_work();
