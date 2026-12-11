-- Phase 4 (2/3): what friends see of a library and of a person, reviews.
--
-- Library (households.friends_visibility, owner only, `set_household_friends_visibility`):
--   'private'  friends see nothing of it;
--   'friends'  (default) visible to X when X is a friend of at least one account member of it.
-- Existing libraries one of whose account members had set `profiles.library_visibility` to
-- 'private' start 'private'. A member of a library always sees it in full (Phase 1).
-- What a friend reads of a visible library (`friend_libraries`, `friend_library_copies`): its
-- name, copy counts, and per copy the book (title, authors, cover URL — never a Storage path —,
-- work key) and its availability ('available' / 'lent'). Never: location, provenance, loans,
-- borrowers, scans, member names (other than the friends the caller already knows), statuses.
-- Searched in Postgres (`ilike` on title and authors, paginated): friends' copies are not in the
-- Meilisearch tenant token. Fine for libraries of a few thousand books; see the README.
--
-- Person (profiles.library_visibility, their own switch, 'friends' or 'public' = shared with
-- friends, 'private' = not): `friend_profile` returns the friend's reads (works marked read) and
-- non-private reviews only when shared; the reads and reviews of managed profiles (children)
-- are never shown to friends.
--
-- Reviews: `upsert_review`, `delete_review`, `work_reviews`. A review keeps a snapshot of its
-- work (title, authors, cover URL), filled from a copy of the member's library, else from the
-- arguments. `rating_avg` of the library document stays the library's own average.
--
-- Errors:
--   42501 (403) not_authenticated, not_household_owner
--   22023 (400) not_a_friend, invalid_visibility, invalid_work_key, invalid_rating,
--               invalid_comment, empty_review, invalid_query
--   PT404       household_not_found, member_not_found

-- ---------------------------------------------------------------------------------------------
-- Library visibility
-- ---------------------------------------------------------------------------------------------

alter table public.households
  add column friends_visibility text not null default 'friends'
    check (friends_visibility in ('private', 'friends'));

update public.households h set friends_visibility = 'private'
where exists (
  select 1 from public.household_members m
  join public.profiles p on p.id = m.user_id
  where m.household_id = h.id and p.library_visibility = 'private'
);

-- The library is visible to `p_user_id` as a friend's library: 'friends' and a friend of one of
-- its account members. (Membership is not considered: members see their libraries anyway.)
create function private.library_visible_to(p_household_id uuid, p_user_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.households h
    where h.id = p_household_id and h.friends_visibility = 'friends'
      and exists (
        select 1 from public.household_members m
        join public.friendships f
          on f.status = 'accepted'
          and ((f.user_a = m.user_id and f.user_b = p_user_id)
            or (f.user_b = m.user_id and f.user_a = p_user_id))
        where m.household_id = h.id and m.user_id is not null
      )
  );
$$;
revoke all on function private.library_visible_to(uuid, uuid) from public;

-- Libraries visible to the caller as friends' libraries (not the caller's own).
create function private.visible_friend_household_ids() returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct m.household_id), '{}')
  from public.friendships f
  join public.household_members m
    on m.user_id = case when f.user_a = (select auth.uid()) then f.user_b else f.user_a end
  join public.households h on h.id = m.household_id and h.friends_visibility = 'friends'
  where f.status = 'accepted'
    and (f.user_a = (select auth.uid()) or f.user_b = (select auth.uid()))
    and not (m.household_id = any(private.my_household_ids()));
$$;
revoke all on function private.visible_friend_household_ids() from public;

create function public.set_household_friends_visibility(p_household_id uuid, p_visibility text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_visibility is null or p_visibility not in ('private', 'friends') then
    raise exception 'invalid_visibility' using errcode = '22023';
  end if;
  perform 1 from public.households h where h.id = p_household_id for update;
  if not found then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  select m.role into v_role from public.household_members m
  where m.household_id = p_household_id and m.user_id = (select auth.uid());
  if not found then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  if v_role is distinct from 'owner' then
    raise exception 'not_household_owner' using errcode = '42501';
  end if;
  update public.households h set friends_visibility = p_visibility where h.id = p_household_id;
  return jsonb_build_object('household_id', p_household_id, 'friends_visibility', p_visibility);
end;
$$;

-- get_my_context: each library also carries `friends_visibility`.
create or replace function public.get_my_context() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'profile', (select to_jsonb(p) from public.profiles p where p.id = (select auth.uid())),
    'households', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', h.id,
          'name', h.name,
          'created_by', h.created_by,
          'created_at', h.created_at,
          'friends_visibility', h.friends_visibility,
          'role', me.role,
          'my_member_id', me.id,
          'members', (
            select jsonb_agg(to_jsonb(m) order by m.is_managed, m.created_at, m.id)
            from public.household_members m
            where m.household_id = h.id
          )
        )
        order by h.created_at, h.id
      )
      from public.households h
      join public.household_members me on me.household_id = h.id and me.user_id = (select auth.uid())
    ), '[]'::jsonb)
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- Friends' libraries
-- ---------------------------------------------------------------------------------------------

-- A cover URL a friend may receive: http(s) URLs only, never a Storage path of the library.
create function private.public_cover(p_value text) returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_value ~* '^https?://' then p_value end;
$$;

-- 'available' (at home, no open offer or loan) or 'lent'.
create function private.copy_availability(p_copy public.copies) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_copy.status = 'home' and not exists (
      select 1 from public.loans l
      where l.copy_id = p_copy.id and l.status in ('pending', 'active')
    ) then 'available'
    else 'lent'
  end;
$$;
revoke all on function private.copy_availability(public.copies) from public;

create function private.friend_library_json(p_household_id uuid) returns jsonb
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
revoke all on function private.friend_library_json(uuid) from public;

-- The libraries of the friend `p_user_id` the caller can see (not the caller's own).
create function public.friend_libraries(p_user_id uuid) returns jsonb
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
  if p_user_id is null or not private.are_friends(v_me, p_user_id) then
    raise exception 'not_a_friend' using errcode = '22023';
  end if;
  return coalesce((
    select jsonb_agg(private.friend_library_json(h.id) order by h.created_at, h.id)
    from public.households h
    join public.household_members m on m.household_id = h.id and m.user_id = p_user_id
    where h.friends_visibility = 'friends'
      and not (h.id = any(private.my_household_ids()))
  ), '[]'::jsonb);
end;
$$;

-- The copies of a friend's visible library (not given away), title order, paginated.
-- `p_query` (2+ characters) filters on title and authors. { total, items: [...] }.
create function public.friend_library_copies(
  p_household_id uuid,
  p_query text default null,
  p_limit integer default 50,
  p_offset integer default 0
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_query text := private.search_text(p_query);
  v_pattern text;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_household_id is null or not private.library_visible_to(p_household_id, v_me) then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  if v_query <> '' and char_length(v_query) < 2 or char_length(v_query) > 100 then
    raise exception 'invalid_query' using errcode = '22023';
  end if;
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return (
    with matching as (
      select c.* from public.copies c
      where c.household_id = p_household_id and c.status <> 'given_away'
        and (
          v_query = ''
          or private.search_text(c.title_snapshot) like v_pattern
          or private.search_text(array_to_string(c.authors_snapshot, ' ')) like v_pattern
        )
    )
    select jsonb_build_object(
      'total', (select count(*) from matching),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'copy_id', page.id,
          'work_key', page.work_key,
          'ol_work_id', page.ol_work_id,
          'title', page.title_snapshot,
          'authors', to_jsonb(page.authors_snapshot),
          'cover_url', private.public_cover(page.cover_url_snapshot),
          'availability', private.copy_availability(page)
        ) order by lower(page.title_snapshot), page.id)
        from (
          select m.* from matching m
          order by lower(m.title_snapshot), m.id
          limit v_limit offset v_offset
        ) page
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Work snapshots, reviews
-- ---------------------------------------------------------------------------------------------

-- Title, authors and cover of a work, from a copy: of the given libraries first, else (catalogue
-- works only, never a custom book) of any library.
create function private.work_snapshot(p_work_key text, p_household_ids uuid[]) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'title', c.title_snapshot,
    'authors', to_jsonb(c.authors_snapshot),
    'cover_url', private.public_cover(c.cover_url_snapshot)
  )
  from public.copies c
  where c.work_key = p_work_key
    and (c.household_id = any(p_household_ids) or p_work_key like 'ol:%')
  order by c.household_id = any(p_household_ids) desc, c.created_at, c.id
  limit 1;
$$;
revoke all on function private.work_snapshot(text, uuid[]) from public;

alter table public.reviews
  add column title_snapshot text check (title_snapshot is null or char_length(title_snapshot) <= 300),
  add column authors_snapshot text[] not null default '{}',
  add column cover_url_snapshot text
    check (cover_url_snapshot is null or char_length(cover_url_snapshot) <= 2048);

-- Fills the snapshot of a review written without one (direct writes: the columns have no grant).
create function private.fill_review_snapshot() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_snapshot jsonb;
begin
  if new.title_snapshot is null then
    v_snapshot := private.work_snapshot(new.work_key, array(
      select m.household_id from public.household_members m where m.id = new.member_id));
    if v_snapshot is not null then
      new.title_snapshot := v_snapshot ->> 'title';
      new.authors_snapshot := array(select jsonb_array_elements_text(v_snapshot -> 'authors'));
      new.cover_url_snapshot := v_snapshot ->> 'cover_url';
    end if;
  end if;
  return new;
end;
$$;

create trigger reviews_fill_snapshot before insert or update on public.reviews
  for each row execute function private.fill_review_snapshot();

-- Existing reviews (their dates unchanged).
alter table public.reviews disable trigger reviews_touch_updated_at;
update public.reviews v set title_snapshot = null where v.title_snapshot is null;
alter table public.reviews enable trigger reviews_touch_updated_at;

-- Writes the review of a member (the caller, or a managed profile of the caller's libraries) of
-- a work. `p_rating` 1..5 or null, `p_comment` up to 2000 characters or null, not both null.
-- `p_private`: only who can act as the member reads it (not the library, not friends).
-- `p_title`/`p_authors`/`p_cover_url`: the work, when the member's library has no copy of it.
create function public.upsert_review(
  p_member_id uuid,
  p_work_key text,
  p_rating integer default null,
  p_comment text default null,
  p_private boolean default false,
  p_title text default null,
  p_authors text[] default null,
  p_cover_url text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_snapshot jsonb;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_review public.reviews;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_member_id is null or not private.can_write_member(p_member_id) then
    raise exception 'member_not_found' using errcode = 'PT404';
  end if;
  if p_work_key is null or not private.is_valid_work_key(p_work_key) then
    raise exception 'invalid_work_key' using errcode = '22023';
  end if;
  if p_rating is not null and p_rating not between 1 and 5 then
    raise exception 'invalid_rating' using errcode = '22023';
  end if;
  if char_length(v_comment) > 2000 then
    raise exception 'invalid_comment' using errcode = '22023';
  end if;
  if p_rating is null and v_comment is null then
    raise exception 'empty_review' using errcode = '22023';
  end if;

  v_snapshot := private.work_snapshot(p_work_key, array(
    select m.household_id from public.household_members m where m.id = p_member_id));
  if v_snapshot is null and v_title is not null then
    if char_length(v_title) > 300
      or cardinality(p_authors) > 50
      or exists (select 1 from unnest(p_authors) a where a is null or char_length(a) > 300)
    then
      raise exception 'invalid_work_key' using errcode = '22023';
    end if;
    v_snapshot := jsonb_build_object(
      'title', v_title,
      'authors', to_jsonb(coalesce(p_authors, '{}')),
      'cover_url', private.public_cover(left(p_cover_url, 2048))
    );
  end if;

  insert into public.reviews (
    member_id, work_key, rating, comment, visibility,
    title_snapshot, authors_snapshot, cover_url_snapshot
  ) values (
    p_member_id, p_work_key, p_rating, v_comment,
    case when coalesce(p_private, false) then 'private' else 'friends' end,
    v_snapshot ->> 'title',
    coalesce(array(select jsonb_array_elements_text(v_snapshot -> 'authors')), '{}'),
    v_snapshot ->> 'cover_url'
  )
  on conflict (member_id, work_key) do update
  set rating = excluded.rating,
      comment = excluded.comment,
      visibility = excluded.visibility,
      title_snapshot = coalesce(excluded.title_snapshot, public.reviews.title_snapshot),
      authors_snapshot = case when excluded.title_snapshot is not null
        then excluded.authors_snapshot else public.reviews.authors_snapshot end,
      cover_url_snapshot = case when excluded.title_snapshot is not null
        then excluded.cover_url_snapshot else public.reviews.cover_url_snapshot end
  returning * into v_review;

  return jsonb_build_object(
    'member_id', v_review.member_id,
    'work_key', v_review.work_key,
    'rating', v_review.rating,
    'comment', v_review.comment,
    'private', v_review.visibility = 'private',
    'title', v_review.title_snapshot,
    'authors', to_jsonb(v_review.authors_snapshot),
    'cover_url', v_review.cover_url_snapshot,
    'created_at', v_review.created_at,
    'updated_at', v_review.updated_at
  );
end;
$$;

-- Deletes a review the caller can write. True when one was deleted.
create function public.delete_review(p_member_id uuid, p_work_key text) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_member_id is null or not private.can_write_member(p_member_id) then
    raise exception 'member_not_found' using errcode = 'PT404';
  end if;
  delete from public.reviews v where v.member_id = p_member_id and v.work_key = p_work_key;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- The account member rows whose reads and reviews a friend may see: the caller's friends with a
-- shared activity ('friends' or 'public'), outside the caller's libraries.
create function private.shared_friend_members() returns table (member_id uuid, user_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.user_id
  from public.friendships f
  join public.household_members m
    on m.user_id = case when f.user_a = (select auth.uid()) then f.user_b else f.user_a end
  join public.profiles p on p.id = m.user_id and p.library_visibility in ('friends', 'public')
  where f.status = 'accepted'
    and (f.user_a = (select auth.uid()) or f.user_b = (select auth.uid()));
$$;
revoke all on function private.shared_friend_members() from public;

-- Reviews of a work: my libraries' members (private ones only when I can act as the member) and
-- my friends' non-private ones (one per friend, the latest). { work_key, count, average, reviews }.
create function public.work_reviews(p_work_key text) returns jsonb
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
  if p_work_key is null or not private.is_valid_work_key(p_work_key) then
    raise exception 'invalid_work_key' using errcode = '22023';
  end if;

  return (
    with library as (
      select v.*, m.display_name as author_name, m.user_id, 'library'::text as source,
        private.can_write_member(m.id) as mine
      from public.reviews v
      join public.household_members m on m.id = v.member_id
      where v.work_key = p_work_key
        and m.household_id = any(private.my_household_ids())
        and (v.visibility <> 'private' or private.can_write_member(m.id))
    ),
    friends as (
      select distinct on (s.user_id) v.*, p.display_name as author_name, s.user_id,
        'friend'::text as source, false as mine
      from private.shared_friend_members() s
      join public.reviews v on v.member_id = s.member_id
      join public.profiles p on p.id = s.user_id
      where v.work_key = p_work_key and v.visibility <> 'private'
        and not exists (select 1 from library l where l.user_id = s.user_id)
      order by s.user_id, v.updated_at desc
    ),
    everything as (
      select * from library union all select * from friends
    )
    select jsonb_build_object(
      'work_key', p_work_key,
      'count', (select count(*) from everything),
      'rating_count', (select count(rating) from everything),
      'average', (select round(avg(rating), 2)::float8 from everything),
      'reviews', coalesce((
        select jsonb_agg(jsonb_build_object(
          'member_id', case when e.source = 'library' then e.member_id end,
          'user_id', e.user_id,
          'author_name', e.author_name,
          'source', e.source,
          'mine', e.mine,
          'rating', e.rating,
          'comment', e.comment,
          'private', e.visibility = 'private',
          'created_at', e.created_at,
          'updated_at', e.updated_at
        ) order by e.updated_at desc, e.member_id)
        from everything e
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- A friend's profile
-- ---------------------------------------------------------------------------------------------

-- Display name, avatar, visible libraries, and when the friend shares their activity: counts,
-- the 20 most recent works read and the 20 most recent non-private reviews (their own, never
-- their managed profiles').
create function public.friend_profile(p_user_id uuid) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_profile public.profiles;
  v_shares boolean;
  v_households uuid[];
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_user_id is null or not private.are_friends(v_me, p_user_id) then
    raise exception 'not_a_friend' using errcode = '22023';
  end if;
  select * into v_profile from public.profiles p where p.id = p_user_id;
  v_shares := v_profile.library_visibility in ('friends', 'public');
  v_households := array(
    select m.household_id from public.household_members m where m.user_id = p_user_id);

  return jsonb_build_object(
    'user_id', v_profile.id,
    'display_name', v_profile.display_name,
    'avatar_url', v_profile.avatar_url,
    'shares_activity', v_shares,
    'libraries', public.friend_libraries(p_user_id),
    'counts', jsonb_build_object(
      'read', case when v_shares then (
        select count(distinct r.work_key) from public.reads r
        join public.household_members m on m.id = r.member_id
        where m.user_id = p_user_id and r.status = 'read'
      ) else 0 end,
      'reviews', case when v_shares then (
        select count(distinct v.work_key) from public.reviews v
        join public.household_members m on m.id = v.member_id
        where m.user_id = p_user_id and v.visibility <> 'private'
      ) else 0 end
    ),
    'recent_reads', case when v_shares then coalesce((
      select jsonb_agg(jsonb_build_object(
        'work_key', r.work_key,
        'read_at', r.read_at,
        'book', private.work_snapshot(r.work_key, v_households)
      ) order by r.read_at desc, r.work_key)
      from (
        select d.* from (
          select distinct on (x.work_key) x.work_key,
            coalesce(x.finished_at::timestamptz, x.updated_at) as read_at
          from public.reads x
          join public.household_members m on m.id = x.member_id
          where m.user_id = p_user_id and x.status = 'read'
          order by x.work_key, coalesce(x.finished_at::timestamptz, x.updated_at) desc
        ) d
        order by d.read_at desc
        limit 20
      ) r
    ), '[]'::jsonb) else '[]'::jsonb end,
    'reviews', case when v_shares then coalesce((
      select jsonb_agg(jsonb_build_object(
        'work_key', v.work_key,
        'rating', v.rating,
        'comment', v.comment,
        'book', jsonb_build_object(
          'title', v.title_snapshot,
          'authors', to_jsonb(v.authors_snapshot),
          'cover_url', v.cover_url_snapshot
        ),
        'updated_at', v.updated_at
      ) order by v.updated_at desc, v.work_key)
      from (
        select d.* from (
          select distinct on (x.work_key) x.*
          from public.reviews x
          join public.household_members m on m.id = x.member_id
          where m.user_id = p_user_id and x.visibility <> 'private'
          order by x.work_key, x.updated_at desc
        ) d
        order by d.updated_at desc
        limit 20
      ) v
    ), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------

revoke all on function
  public.set_household_friends_visibility(uuid, text),
  public.friend_libraries(uuid),
  public.friend_library_copies(uuid, text, integer, integer),
  public.upsert_review(uuid, text, integer, text, boolean, text, text[], text),
  public.delete_review(uuid, text),
  public.work_reviews(text),
  public.friend_profile(uuid)
from public, anon;
grant execute on function
  public.set_household_friends_visibility(uuid, text),
  public.friend_libraries(uuid),
  public.friend_library_copies(uuid, text, integer, integer),
  public.upsert_review(uuid, text, integer, text, boolean, text, text[], text),
  public.delete_review(uuid, text),
  public.work_reviews(text),
  public.friend_profile(uuid)
to authenticated;
