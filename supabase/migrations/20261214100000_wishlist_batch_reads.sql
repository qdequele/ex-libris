-- A wishlist per library, seen by friends, and read statuses set on many books at once.
--
-- Wishlist: a reading list of kind 'wishlist', at most one per household, created on first use
-- by `ensure_wishlist`. Its members edit it like any list but cannot rename or delete it. The
-- friends who can see the library (`households.friends_visibility = 'friends'`, see
-- `private.library_visible_to`) read it with `friend_wishlist`, for instance to pick a present.
-- A book leaves the wishlist when the household gets a copy of it.
--
-- Read statuses: `set_read_status_many` does what `set_read_status` does, for up to 500 works.
--
-- Errors:
--   22023  invalid_work_keys, invalid_status, invalid_work_key
--   42501  not_allowed
--   PT404  reading_list_not_found (also when the caller may not see the wishlist)

-- ---------------------------------------------------------------------------------------------
-- Wishlist
-- ---------------------------------------------------------------------------------------------

alter table public.reading_lists
  add column kind text not null default 'list' check (kind in ('list', 'wishlist'));

create unique index reading_lists_one_wishlist_idx on public.reading_lists (household_id)
  where kind = 'wishlist';

-- The wishlist keeps its name and its place: a member can empty it, not delete or rename it.
-- (Restrictive policies do not stop the cascade when the household is deleted.)
create policy reading_lists_keep_wishlist on public.reading_lists
  as restrictive for delete to authenticated
  using (kind = 'list');

create policy reading_lists_keep_wishlist_name on public.reading_lists
  as restrictive for update to authenticated
  using (kind = 'list');

-- The wishlist of the household, created if it has none. Returns its id.
create function public.ensure_wishlist(p_household_id uuid) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_household_id is null or not private.is_household_member(p_household_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select l.id into v_id
  from public.reading_lists l
  where l.household_id = p_household_id and l.kind = 'wishlist';
  if v_id is not null then
    return v_id;
  end if;
  insert into public.reading_lists (household_id, name, kind)
  values (p_household_id, 'Envies', 'wishlist')
  on conflict (household_id) where kind = 'wishlist' do nothing
  returning id into v_id;
  if v_id is null then
    select l.id into v_id
    from public.reading_lists l
    where l.household_id = p_household_id and l.kind = 'wishlist';
  end if;
  return v_id;
end;
$$;

-- The wishlist of a friend's library: { household_id, name, items: [...] } in list order.
create function public.friend_wishlist(p_household_id uuid) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_household_id is null or not private.library_visible_to(p_household_id, v_me) then
    raise exception 'reading_list_not_found' using errcode = 'PT404';
  end if;
  return (
    select jsonb_build_object(
      'household_id', h.id,
      'name', h.name,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'work_key', i.work_key,
          'title', i.title_snapshot,
          'authors', i.authors_snapshot,
          'cover_url', private.public_cover(i.cover_url_snapshot),
          'added_at', i.added_at
        ) order by i.added_at desc, i.title_snapshot, i.work_key)
        from public.reading_lists l
        join public.reading_list_items i on i.list_id = l.id
        where l.household_id = h.id and l.kind = 'wishlist'
      ), '[]'::jsonb)
    )
    from public.households h
    where h.id = p_household_id
  );
end;
$$;

revoke all on function public.ensure_wishlist(uuid), public.friend_wishlist(uuid)
  from public, anon;
grant execute on function public.ensure_wishlist(uuid), public.friend_wishlist(uuid)
  to authenticated;

-- A friend's library also says how many books its wishlist holds.
create or replace function private.friend_library_json(p_household_id uuid) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'household_id', h.id,
    'name', h.name,
    'copies_count', (
      select count(*) from public.copies c
      where c.household_id = h.id and c.status <> 'given_away'
    ),
    'available_count', (
      select count(*) from public.copies c
      where c.household_id = h.id and private.copy_availability(c) = 'available'
    ),
    'wishlist_count', (
      select count(*)
      from public.reading_lists l
      join public.reading_list_items i on i.list_id = l.id
      where l.household_id = h.id and l.kind = 'wishlist'
    ),
    -- The caller's friends among its account members (never the other members).
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', p.id, 'display_name', p.display_name)
        order by lower(p.display_name), p.id)
      from public.household_members m
      join public.profiles p on p.id = m.user_id
      where m.household_id = h.id and private.are_friends((select auth.uid()), m.user_id)
    ), '[]'::jsonb)
  )
  from public.households h
  where h.id = p_household_id;
$$;

-- A book the household gets leaves its wishlist.
create function private.clear_wishlist_work() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.reading_list_items i
  using public.reading_lists l
  where i.list_id = l.id
    and l.household_id = new.household_id
    and l.kind = 'wishlist'
    and i.work_key = new.work_key;
  return null;
end;
$$;

revoke all on function private.clear_wishlist_work() from public;

create trigger copies_clear_wishlist_work
  after insert or update of household_id, ol_work_id, custom_book_id on public.copies
  for each row execute function private.clear_wishlist_work();

-- ---------------------------------------------------------------------------------------------
-- Read statuses of many books
-- ---------------------------------------------------------------------------------------------

-- Sets (or clears, with a null status) the status of each work for one profile. Returns the
-- number of works. Same rules as `set_read_status`: a finished book keeps its date.
create function public.set_read_status_many(
  p_member_id uuid,
  p_work_keys text[],
  p_status text default null
) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_keys text[];
begin
  if p_work_keys is null or cardinality(p_work_keys) = 0 or cardinality(p_work_keys) > 500 then
    raise exception 'invalid_work_keys' using errcode = '22023';
  end if;
  select array_agg(distinct k) into v_keys from unnest(p_work_keys) as k;
  if exists (select 1 from unnest(v_keys) as k where not private.is_valid_work_key(coalesce(k, ''))) then
    raise exception 'invalid_work_key' using errcode = '22023';
  end if;
  if p_status is not null and p_status not in ('to_read', 'reading', 'read') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if not private.can_write_member(p_member_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  if p_status is null then
    delete from public.reads r where r.member_id = p_member_id and r.work_key = any(v_keys);
    return cardinality(v_keys);
  end if;

  insert into public.reads as r (member_id, work_key, status, finished_at)
  select p_member_id, k, p_status, case when p_status = 'read' then current_date end
  from unnest(v_keys) as k
  on conflict (member_id, work_key) do update
  set status = excluded.status,
      finished_at = case
        when excluded.status = 'read' then coalesce(r.finished_at, current_date)
      end;
  return cardinality(v_keys);
end;
$$;

revoke all on function public.set_read_status_many(uuid, text[], text) from public, anon;
grant execute on function public.set_read_status_many(uuid, text[], text) to authenticated;
