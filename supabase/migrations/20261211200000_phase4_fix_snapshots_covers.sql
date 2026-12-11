-- Phase 4 security review, what non-members read of a book:
--   2. `friend_profile` took the book of a read / review from any library of the friend, private
--      ones included (custom book titles). It now names a work only from the friend's libraries
--      the caller sees (or shares); otherwise `book` is null (reads) or empty (reviews of custom
--      works). A review of a catalogue work keeps its own snapshot.
--   3. `work_snapshot` fell back to a copy of ANY library for `ol:` works (reached through
--      `upsert_review` and the review snapshot trigger): free-text titles and covers of other
--      libraries, and an "someone owns work X" oracle. It now reads the given libraries only;
--      `upsert_review` then uses its arguments, else nothing.
--   4. A cover served to non-members (friends' copies, who has this book, friend profiles, review
--      snapshots, loans) must be an https URL of `covers.openlibrary.org`: any other URL (a
--      tracking pixel on friends' phones) and any Storage path (custom covers live in the private
--      `covers` bucket: there is no public bucket) give null, and the app shows its placeholder.
--      The library's own copies keep their value.
--   5. A loan copied the copy's raw cover (a Storage path of the lending library) and showed it to
--      the borrower, also after the loan ended. Loans now store the public cover only.
--   8. `reviews` was writable directly (Phase 1 grants: comments of any length, `visibility`
--      'public'). The RPCs (`upsert_review`, `delete_review`) are now the only write path.

-- ---------------------------------------------------------------------------------------------
-- 4. Public covers
-- ---------------------------------------------------------------------------------------------

-- A cover URL that may reach non-members: https on covers.openlibrary.org, else null.
create or replace function private.public_cover(p_value text) returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when char_length(p_value) <= 2048 and p_value ~ '^https://covers\.openlibrary\.org/[^[:space:]]*$'
    then p_value
  end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. Loans keep the public cover only
-- ---------------------------------------------------------------------------------------------

create function private.loan_public_cover() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.cover_url_snapshot := private.public_cover(new.cover_url_snapshot);
  return new;
end;
$$;

revoke all on function private.loan_public_cover() from public;

create trigger loans_public_cover before insert or update of cover_url_snapshot on public.loans
  for each row execute function private.loan_public_cover();

update public.loans l set cover_url_snapshot = private.public_cover(l.cover_url_snapshot)
where l.cover_url_snapshot is distinct from private.public_cover(l.cover_url_snapshot);

-- ---------------------------------------------------------------------------------------------
-- 3. Work snapshots from the given libraries only
-- ---------------------------------------------------------------------------------------------

-- Title, authors and public cover of a work, from a copy of the given libraries (never another
-- library's), or null.
create or replace function private.work_snapshot(p_work_key text, p_household_ids uuid[])
returns jsonb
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
  where c.work_key = p_work_key and c.household_id = any(p_household_ids)
  order by c.created_at, c.id
  limit 1;
$$;

-- Stored review snapshots: public covers only (their dates unchanged).
alter table public.reviews disable trigger reviews_touch_updated_at;
update public.reviews v set cover_url_snapshot = private.public_cover(v.cover_url_snapshot)
where v.cover_url_snapshot is distinct from private.public_cover(v.cover_url_snapshot);
alter table public.reviews enable trigger reviews_touch_updated_at;

-- ---------------------------------------------------------------------------------------------
-- 2. A friend's profile names works from the libraries the caller sees only
-- ---------------------------------------------------------------------------------------------

create or replace function public.friend_profile(p_user_id uuid) returns jsonb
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
  -- The friend's libraries the caller may read books of: visible to them as a friend's, or
  -- shared with them.
  v_households := array(
    select m.household_id from public.household_members m
    where m.user_id = p_user_id
      and (
        private.library_visible_to(m.household_id, v_me)
        or m.household_id = any(private.my_household_ids())
      )
  );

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
        -- A copy of a library the caller sees, else the review's own snapshot for a catalogue
        -- work; a custom work of a library the caller does not see stays unnamed.
        'book', coalesce(
          private.work_snapshot(v.work_key, v_households),
          case when v.work_key like 'ol:%' then jsonb_build_object(
            'title', v.title_snapshot,
            'authors', to_jsonb(v.authors_snapshot),
            'cover_url', private.public_cover(v.cover_url_snapshot)
          ) end,
          jsonb_build_object('title', null, 'authors', '[]'::jsonb, 'cover_url', null)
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
-- 8. Reviews are written through the RPCs only
-- ---------------------------------------------------------------------------------------------

revoke insert, update, delete on public.reviews from authenticated, anon;

notify pgrst, 'reload schema';
