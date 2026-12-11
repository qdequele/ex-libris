-- Phase 4 (1/3): finding people by name, friend requests.
--
-- - `profiles.discoverable` (default true): false hides the person from `search_people` (except
--   for their friends). `update_my_profile` gains `p_discoverable`.
-- - `search_people(p_query)`: accounts whose display name has a word starting with the query
--   (2 to 50 characters, accents and case ignored), at most 20, never the caller; only
--   `user_id`, `display_name`, `avatar_url` and the relation to the caller.
-- - Friend requests are `friendships` rows with status `pending` (`user_a` asked `user_b`):
--   `send_friend_request` (a request in the other direction is accepted instead),
--   `respond_to_friend_request`, `cancel_friend_request`, `my_friend_requests`. A declined
--   request cannot be sent again to the same person for 30 days.
-- - Throttles (per user, `too_many_attempts` PT429): 60 searches per 10 minutes, 20 new friend
--   requests per day. Both RPCs write (the throttle), so they refuse a read-only transaction
--   (`read_only_transaction`, 25006 → 405): call them with POST.
-- - Notifications `friend_request` (to the asked person) and `friend_accepted` (to the asker).
--
-- Errors:
--   42501 (403) not_authenticated
--   22023 (400) invalid_query, invalid_recipient
--   25006 (405) read_only_transaction
--   PT404       user_not_found, friend_request_not_found
--   PT429       too_many_attempts

create extension if not exists unaccent with schema extensions;

-- ---------------------------------------------------------------------------------------------
-- Profile setting
-- ---------------------------------------------------------------------------------------------

alter table public.profiles add column discoverable boolean not null default true;

drop function public.update_my_profile(text, text, text, boolean);

-- Updates the caller's profile. A new display name is also applied to the caller's member rows.
-- `p_onboarded`: true sets `onboarded_at` (kept if already set), false clears it.
-- `p_discoverable`: whether other people find the caller by name (`search_people`).
create function public.update_my_profile(
  p_display_name text default null,
  p_avatar_url text default null,
  p_library_visibility text default null,
  p_onboarded boolean default null,
  p_discoverable boolean default null
) returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
  v_name text;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_display_name is not null then
    v_name := private.clean_name(p_display_name, 'display_name');
  end if;
  if p_library_visibility is not null
    and p_library_visibility not in ('private', 'friends', 'public')
  then
    raise exception 'invalid_library_visibility' using errcode = '22023';
  end if;

  update public.profiles p
  set display_name = coalesce(v_name, p.display_name),
      avatar_url = coalesce(p_avatar_url, p.avatar_url),
      library_visibility = coalesce(p_library_visibility, p.library_visibility),
      discoverable = coalesce(p_discoverable, p.discoverable),
      onboarded_at = case
        when p_onboarded is null then p.onboarded_at
        when p_onboarded then coalesce(p.onboarded_at, now())
      end
  where p.id = (select auth.uid())
  returning * into v_profile;

  if v_name is not null then
    update public.household_members m set display_name = v_name
    where m.user_id = (select auth.uid());
  end if;

  return v_profile;
end;
$$;

revoke all on function public.update_my_profile(text, text, text, boolean, boolean) from public, anon;
grant execute on function public.update_my_profile(text, text, text, boolean, boolean)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Throttle
-- ---------------------------------------------------------------------------------------------

create table private.rate_events (
  user_id uuid not null,
  action text not null,
  at timestamptz not null default now()
);
create index rate_events_user_action_idx on private.rate_events (user_id, action, at);
alter table private.rate_events enable row level security;

-- Records one `p_action` of the caller, or raises `too_many_attempts` when `p_max` were already
-- recorded within `p_window`. Serialised per user and action; refuses a read-only transaction
-- (a GET of the RPC would not record anything).
create function private.check_rate(p_action text, p_max integer, p_window interval) returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'read_only_transaction' using errcode = '25006';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('exlibris.rate:' || p_action || ':' || v_me, 0));
  delete from private.rate_events e
  where e.user_id = v_me and e.action = p_action and e.at < now() - greatest(p_window, interval '1 day');
  if (
    select count(*) from private.rate_events e
    where e.user_id = v_me and e.action = p_action and e.at > now() - p_window
  ) >= p_max then
    raise exception 'too_many_attempts' using errcode = 'PT429';
  end if;
  insert into private.rate_events (user_id, action) values (v_me, p_action);
end;
$$;
revoke all on function private.check_rate(text, integer, interval) from public;

-- ---------------------------------------------------------------------------------------------
-- Relation between the caller and another user
-- ---------------------------------------------------------------------------------------------

-- 'friend', 'request_sent' (I asked), 'request_received' (they asked), or 'none'.
create function private.relation_to(p_me uuid, p_other uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      when f.status = 'accepted' then 'friend'
      when f.user_a = p_me then 'request_sent'
      else 'request_received'
    end
    from public.friendships f
    where least(f.user_a, f.user_b) = least(p_me, p_other)
      and greatest(f.user_a, f.user_b) = greatest(p_me, p_other)
  ), 'none');
$$;
revoke all on function private.relation_to(uuid, uuid) from public;

-- Lower case, without accents, single spaces.
create function private.search_text(p_value text) returns text
language sql
stable
set search_path = ''
as $$
  select lower(regexp_replace(btrim(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(p_value, ''))), '\s+', ' ', 'g'));
$$;

-- ---------------------------------------------------------------------------------------------
-- Search by name
-- ---------------------------------------------------------------------------------------------

create function public.search_people(p_query text) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_query text := private.search_text(p_query);
  v_pattern text;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if char_length(v_query) < 2 or char_length(v_query) > 50 then
    raise exception 'invalid_query' using errcode = '22023';
  end if;
  perform private.check_rate('search_people', 60, interval '10 minutes');
  v_pattern := replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'user_id', r.id,
        'display_name', r.display_name,
        'avatar_url', r.avatar_url,
        'relation', r.relation
      )
      order by r.rank, lower(r.display_name), r.id
    )
    from (
      select p.id, p.display_name, p.avatar_url, private.relation_to(v_me, p.id) as relation,
        case when private.search_text(p.display_name) like v_pattern then 0 else 1 end as rank
      from public.profiles p
      where p.id <> v_me
        and (
          private.search_text(p.display_name) like v_pattern
          or private.search_text(p.display_name) like '% ' || v_pattern
        )
        and (p.discoverable or private.are_friends(v_me, p.id))
      order by rank, lower(p.display_name), p.id
      limit 20
    ) r
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Friend requests
-- ---------------------------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'invite_accepted', 'household_joined', 'loan_received', 'loan_accepted', 'loan_declined',
  'loan_returned', 'return_reminder', 'friend_request', 'friend_accepted', 'loan_requested'
));

-- Declined requests: the asker cannot ask the same person again for 30 days.
create table private.friend_request_declines (
  from_user uuid not null references auth.users (id) on delete cascade,
  to_user uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  primary key (from_user, to_user)
);
alter table private.friend_request_declines enable row level security;

-- Result of the friend request RPCs: { user_id, relation }.
create function private.friend_result(p_me uuid, p_other uuid) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('user_id', p_other, 'relation', private.relation_to(p_me, p_other));
$$;
revoke all on function private.friend_result(uuid, uuid) from public;

-- Asks `p_user_id` to be friends. Already friends or already asked: unchanged. They asked me:
-- accepted. The person must be discoverable, or share a library with the caller.
create function public.send_friend_request(p_user_id uuid) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_relation text;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_user_id is null or p_user_id = v_me then
    raise exception 'invalid_recipient' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.profiles p
    where p.id = p_user_id and (p.discoverable or private.shares_household_with(p_user_id))
  ) and private.relation_to(v_me, p_user_id) = 'none' then
    raise exception 'user_not_found' using errcode = 'PT404';
  end if;
  -- One pair at a time (both directions).
  perform pg_advisory_xact_lock(hashtextextended(
    'exlibris.friendship:' || least(v_me, p_user_id) || ':' || greatest(v_me, p_user_id), 0));

  v_relation := private.relation_to(v_me, p_user_id);
  if v_relation in ('friend', 'request_sent') then
    return private.friend_result(v_me, p_user_id);
  end if;
  if v_relation = 'request_received' then
    update public.friendships f set status = 'accepted'
    where f.user_a = p_user_id and f.user_b = v_me and f.status = 'pending';
    perform private.notify_user(p_user_id, 'friend_accepted', jsonb_build_object(
      'by_user_id', v_me, 'by_name', private.profile_name(v_me)));
    return private.friend_result(v_me, p_user_id);
  end if;

  if exists (
    select 1 from private.friend_request_declines d
    where d.from_user = v_me and d.to_user = p_user_id and d.at > now() - interval '30 days'
  ) then
    raise exception 'too_many_attempts' using errcode = 'PT429';
  end if;
  perform private.check_rate('friend_request', 20, interval '1 day');
  insert into public.friendships (user_a, user_b, status) values (v_me, p_user_id, 'pending');
  perform private.notify_user(p_user_id, 'friend_request', jsonb_build_object(
    'from_user_id', v_me, 'from_name', private.profile_name(v_me)));
  return private.friend_result(v_me, p_user_id);
end;
$$;

-- Accepts or declines the request `p_user_id` sent to the caller. Answering again the same way
-- returns the same result.
create function public.respond_to_friend_request(p_user_id uuid, p_accept boolean) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_user_id is null or p_accept is null then
    raise exception 'friend_request_not_found' using errcode = 'PT404';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'exlibris.friendship:' || least(v_me, p_user_id) || ':' || greatest(v_me, p_user_id), 0));

  if not exists (
    select 1 from public.friendships f
    where f.user_a = p_user_id and f.user_b = v_me and f.status = 'pending'
  ) then
    if (p_accept and private.are_friends(v_me, p_user_id))
      or (not p_accept and private.relation_to(v_me, p_user_id) = 'none')
    then
      return private.friend_result(v_me, p_user_id);
    end if;
    raise exception 'friend_request_not_found' using errcode = 'PT404';
  end if;

  if p_accept then
    update public.friendships f set status = 'accepted'
    where f.user_a = p_user_id and f.user_b = v_me;
    perform private.notify_user(p_user_id, 'friend_accepted', jsonb_build_object(
      'by_user_id', v_me, 'by_name', private.profile_name(v_me)));
  else
    delete from public.friendships f where f.user_a = p_user_id and f.user_b = v_me;
    insert into private.friend_request_declines (from_user, to_user) values (p_user_id, v_me)
    on conflict (from_user, to_user) do update set at = now();
  end if;
  return private.friend_result(v_me, p_user_id);
end;
$$;

-- Withdraws a request the caller sent. True when one was withdrawn.
create function public.cancel_friend_request(p_user_id uuid) returns boolean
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
  delete from public.friendships f
  where f.user_a = (select auth.uid()) and f.user_b = p_user_id and f.status = 'pending';
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- { incoming: [...], outgoing: [...] } pending requests, newest first.
create function public.my_friend_requests() returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'incoming', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', p.id, 'display_name', p.display_name, 'avatar_url', p.avatar_url,
        'created_at', f.created_at
      ) order by f.created_at desc, p.id)
      from public.friendships f join public.profiles p on p.id = f.user_a
      where f.user_b = (select auth.uid()) and f.status = 'pending'
    ), '[]'::jsonb),
    'outgoing', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', p.id, 'display_name', p.display_name, 'avatar_url', p.avatar_url,
        'created_at', f.created_at
      ) order by f.created_at desc, p.id)
      from public.friendships f join public.profiles p on p.id = f.user_b
      where f.user_a = (select auth.uid()) and f.status = 'pending'
    ), '[]'::jsonb)
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------

revoke all on function
  public.search_people(text),
  public.send_friend_request(uuid),
  public.respond_to_friend_request(uuid, boolean),
  public.cancel_friend_request(uuid),
  public.my_friend_requests()
from public, anon;
grant execute on function
  public.search_people(text),
  public.send_friend_request(uuid),
  public.respond_to_friend_request(uuid, boolean),
  public.cancel_friend_request(uuid),
  public.my_friend_requests()
to authenticated;
