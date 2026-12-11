-- Phase 4 security review, finding people and friend requests:
--   6. Send / cancel / send flooded a person with `friend_request` notifications. Withdrawing a
--      request now blocks asking the same person again for 24 hours (`too_many_attempts`,
--      PT429), and one person is told of requests from the same asker at most 3 times in 30
--      days (later requests are created, silently).
--   7. `search_people` needs at least 3 letters (after trimming and removing accents; other
--      characters do not count; `invalid_query` otherwise), keeps the 20-result cap and the
--      opt-out, and is served by a trigram index on the normalised display name instead of a
--      scan of every profile.

create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------------------------
-- 7. Search by name
-- ---------------------------------------------------------------------------------------------

-- Lower case, without accents, single spaces. Immutable (the unaccent dictionary is fixed) so
-- that it can be indexed.
alter function private.search_text(text) immutable;

create index profiles_display_name_search_idx on public.profiles
  using gin (private.search_text(display_name) extensions.gin_trgm_ops);

create or replace function public.search_people(p_query text) returns jsonb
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
  if char_length(regexp_replace(v_query, '[^[:alpha:]]', '', 'g')) < 3
    or char_length(v_query) > 50
  then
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
-- 6. Friend requests: cooldown after a withdrawal, notifications capped per pair
-- ---------------------------------------------------------------------------------------------

create table private.friend_request_cancels (
  from_user uuid not null references auth.users (id) on delete cascade,
  to_user uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  primary key (from_user, to_user)
);
alter table private.friend_request_cancels enable row level security;

-- `friend_request` notifications from one asker to one person: at most 3 per 30 days.
create table private.friend_request_notices (
  from_user uuid not null references auth.users (id) on delete cascade,
  to_user uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now()
);
create index friend_request_notices_pair_idx on private.friend_request_notices (from_user, to_user, at);
alter table private.friend_request_notices enable row level security;

create or replace function public.send_friend_request(p_user_id uuid) returns jsonb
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
  ) or exists (
    select 1 from private.friend_request_cancels c
    where c.from_user = v_me and c.to_user = p_user_id and c.at > now() - interval '24 hours'
  ) then
    raise exception 'too_many_attempts' using errcode = 'PT429';
  end if;
  perform private.check_rate('friend_request', 20, interval '1 day');
  insert into public.friendships (user_a, user_b, status) values (v_me, p_user_id, 'pending');

  delete from private.friend_request_notices n
  where n.from_user = v_me and n.to_user = p_user_id and n.at <= now() - interval '30 days';
  if (
    select count(*) from private.friend_request_notices n
    where n.from_user = v_me and n.to_user = p_user_id
  ) < 3 then
    insert into private.friend_request_notices (from_user, to_user) values (v_me, p_user_id);
    perform private.notify_user(p_user_id, 'friend_request', jsonb_build_object(
      'from_user_id', v_me, 'from_name', private.profile_name(v_me)));
  end if;
  return private.friend_result(v_me, p_user_id);
end;
$$;

-- Withdraws a request the caller sent. True when one was withdrawn; the caller cannot ask the
-- same person again for 24 hours.
create or replace function public.cancel_friend_request(p_user_id uuid) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_count integer;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  delete from public.friendships f
  where f.user_a = v_me and f.user_b = p_user_id and f.status = 'pending';
  get diagnostics v_count = row_count;
  if v_count > 0 then
    insert into private.friend_request_cancels (from_user, to_user) values (v_me, p_user_id)
    on conflict (from_user, to_user) do update set at = now();
  end if;
  return v_count > 0;
end;
$$;

notify pgrst, 'reload schema';
