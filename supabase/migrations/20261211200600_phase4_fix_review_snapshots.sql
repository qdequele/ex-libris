-- Phase 4 security re-check, review snapshots shown to friends.
--
-- A review keeps a snapshot of its work (title, authors, cover) taken from a copy of the
-- reviewer's library, whose title is free text any member may edit, private libraries included.
-- For a catalogue (`ol:`) work, `friend_profile` fell back to that snapshot when no library the
-- caller sees has a copy, so a friend could read a private library's edited title. The snapshot
-- is now shown only when the review's library (the reviewer's member row) is one the caller sees
-- (visible as a friend's, or shared); otherwise the book is unnamed (`title` null, no authors,
-- no cover), as for custom works. `work_reviews` returns no book snapshot: unchanged.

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
        -- work when it was taken in a library the caller sees (the reviewer's library of the
        -- review); any other work stays unnamed.
        'book', coalesce(
          private.work_snapshot(v.work_key, v_households),
          case when v.work_key like 'ol:%' and v.source_household_id = any(v_households)
          then jsonb_build_object(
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
          select distinct on (x.work_key) x.*, m.household_id as source_household_id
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

notify pgrst, 'reload schema';
