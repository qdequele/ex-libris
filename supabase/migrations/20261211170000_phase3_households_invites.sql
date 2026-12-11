-- Phase 3 (1/3): libraries shared by invitation, several libraries per person, invitations,
-- friends.
--
-- A "bibliothèque" in the app is a household here. Every member with an account has the same
-- rights on books (copies, custom books, scans, loans): the policies of Phase 1 already give them
-- to any member. The owner (one per household) also manages the membership: remove a member,
-- transfer the ownership, delete the library; any member may invite (household invite) and
-- rename is owner-only (Phase 1 policy).
--
-- Invitations (`invites`) carry an unguessable token (links `exlibris://invite/{token}`) and a
-- short code (10 characters of an unambiguous alphabet, ~49 bits) for typing. Single use,
-- 14 days, revocable. Unknown tokens / codes are throttled: 10 misses per user per 15 minutes.
--
-- Errors (PostgREST maps the SQLSTATE; `PTxyz` answers HTTP xyz, see packages/shared rpc-errors):
--   42501 (403) not_authenticated, not_a_household_member, not_household_owner, not_allowed
--   22023 (400) own_invite, cannot_remove_self
--   PT404       household_not_found, member_not_found, invite_not_found
--   PT409       owner_must_transfer, invite_already_used
--   PT410       invite_expired, invite_revoked
--   PT429       too_many_attempts
-- `invite_not_found` from preview_invite / accept_invite is not raised but returned with the
-- HTTP status set to 404 (`response.status`), so that the failed attempt is recorded (a raise
-- would roll it back). The body has the same shape as a raised error.

-- ---------------------------------------------------------------------------------------------
-- Phase 2 app follow-up: existing users with a library in use skip the onboarding
-- ---------------------------------------------------------------------------------------------

update public.profiles p set onboarded_at = p.created_at
where p.onboarded_at is null
  and (
    exists (
      select 1 from public.household_members me
      join public.copies c on c.household_id = me.household_id
      where me.user_id = p.id
    )
    or exists (
      select 1 from public.household_members me
      join public.household_members other
        on other.household_id = me.household_id and other.id <> me.id
      where me.user_id = p.id
    )
  );

-- ---------------------------------------------------------------------------------------------
-- Loans: columns of Phase 3 (the logic is in the next migration; invites read them)
-- ---------------------------------------------------------------------------------------------

alter table public.loans drop constraint loans_status_check;
alter table public.loans
  add constraint loans_status_check
    check (status in ('pending', 'active', 'returned', 'completed', 'cancelled', 'declined')),
  -- Recipient without the app (free text); exclusive with to_user_id.
  add column to_name text check (to_name is null or char_length(btrim(to_name)) between 1 and 100),
  -- The user who lent / gave (lender_name).
  add column created_by uuid default auth.uid() references auth.users (id) on delete set null,
  -- Snapshot of the copy, for the recipient and the history (the copy may move or disappear).
  add column title_snapshot text,
  add column authors_snapshot text[] not null default '{}',
  add column cover_url_snapshot text,
  add column work_key text,
  add column ended_by uuid references auth.users (id) on delete set null,
  -- Last day a return reminder was queued (daily job).
  add column last_reminder_on date,
  add constraint loans_note_length check (note is null or char_length(note) <= 500),
  add constraint loans_one_recipient check (num_nonnulls(to_user_id, to_name) <= 1);

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- Display name of a user (names are shown across libraries: lender, borrower, inviter).
create function private.profile_name(p_user_id uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.display_name from public.profiles p where p.id = p_user_id;
$$;

create function private.household_name(p_household_id uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select h.name from public.households h where h.id = p_household_id;
$$;

create function private.are_friends(p_a uuid, p_b uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and least(f.user_a, f.user_b) = least(p_a, p_b)
      and greatest(f.user_a, f.user_b) = greatest(p_a, p_b)
  );
$$;

-- An accepted friendship between two users (created, or a pending one accepted).
create function private.befriend(p_a uuid, p_b uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_a is null or p_b is null or p_a = p_b then
    return;
  end if;
  insert into public.friendships (user_a, user_b, status) values (p_a, p_b, 'accepted')
  on conflict do nothing;
  update public.friendships f set status = 'accepted'
  where least(f.user_a, f.user_b) = least(p_a, p_b)
    and greatest(f.user_a, f.user_b) = greatest(p_a, p_b)
    and f.status <> 'accepted';
end;
$$;

-- Makes sure a user has an active library they belong to: keeps the current one, else the
-- oldest of their libraries, else creates a default one ("Bibliothèque de <name>", owner).
-- Returns the active household id (null for a user without profile).
create function private.ensure_active_household(p_user_id uuid) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active uuid;
  v_name text;
  v_household_id uuid;
begin
  select p.active_household_id, p.display_name into v_active, v_name
  from public.profiles p where p.id = p_user_id;
  if not found then
    return null;
  end if;
  if v_active is not null and exists (
    select 1 from public.household_members m
    where m.household_id = v_active and m.user_id = p_user_id
  ) then
    return v_active;
  end if;

  select m.household_id into v_household_id
  from public.household_members m
  where m.user_id = p_user_id
  order by m.created_at, m.id
  limit 1;

  if v_household_id is null then
    insert into public.households (name, created_by)
    values (left('Bibliothèque de ' || v_name, 100), p_user_id)
    returning id into v_household_id;
    insert into public.household_members (household_id, user_id, display_name, role, is_managed)
    values (v_household_id, p_user_id, v_name, 'owner', false);
  end if;

  update public.profiles p set active_household_id = v_household_id where p.id = p_user_id;
  return v_household_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Membership management
-- ---------------------------------------------------------------------------------------------

-- Leaves a library. The owner must first transfer the ownership while other members with an
-- account remain. The last member with an account leaving deletes the library (trigger of the
-- Phase 1 hardening). The caller always keeps an active library (a new default one if needed).
create function public.leave_household(p_household_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_member public.household_members;
  v_active uuid;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  -- Serialises membership changes of the household.
  perform 1 from public.households h where h.id = p_household_id for update;
  select * into v_member from public.household_members m
  where m.household_id = p_household_id and m.user_id = v_me;
  if not found then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  if v_member.role = 'owner' and exists (
    select 1 from public.household_members m
    where m.household_id = p_household_id and m.user_id is not null and m.user_id <> v_me
  ) then
    raise exception 'owner_must_transfer' using errcode = 'PT409';
  end if;

  delete from public.household_members m where m.id = v_member.id;
  v_active := private.ensure_active_household(v_me);

  return jsonb_build_object(
    'household_id', p_household_id,
    'household_deleted', not exists (select 1 from public.households h where h.id = p_household_id),
    'active_household_id', v_active
  );
end;
$$;

-- Owner only: removes a member with an account or a managed profile (not oneself: leave).
create function public.remove_household_member(p_member_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_target public.household_members;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select * into v_target from public.household_members m where m.id = p_member_id;
  if not found or not private.is_household_member(v_target.household_id) then
    raise exception 'member_not_found' using errcode = 'PT404';
  end if;
  perform 1 from public.households h where h.id = v_target.household_id for update;
  if not private.is_household_owner(v_target.household_id) then
    raise exception 'not_household_owner' using errcode = '42501';
  end if;
  if v_target.user_id = v_me then
    raise exception 'cannot_remove_self' using errcode = '22023';
  end if;
  if v_target.role = 'owner' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  delete from public.household_members m where m.id = v_target.id;
  if v_target.user_id is not null then
    perform private.ensure_active_household(v_target.user_id);
  end if;
  return jsonb_build_object('member_id', v_target.id, 'household_id', v_target.household_id);
end;
$$;

-- Owner only: another member with an account becomes the owner, the caller a member.
create function public.transfer_household_ownership(p_household_id uuid, p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_mine public.household_members;
  v_target public.household_members;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if not private.is_household_member(p_household_id) then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  perform 1 from public.households h where h.id = p_household_id for update;
  select * into v_mine from public.household_members m
  where m.household_id = p_household_id and m.user_id = v_me;
  if v_mine.role <> 'owner' then
    raise exception 'not_household_owner' using errcode = '42501';
  end if;
  select * into v_target from public.household_members m
  where m.id = p_member_id and m.household_id = p_household_id;
  if not found then
    raise exception 'member_not_found' using errcode = 'PT404';
  end if;
  if v_target.user_id is null or v_target.id = v_mine.id then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  update public.household_members m set role = 'member' where m.id = v_mine.id;
  update public.household_members m set role = 'owner' where m.id = v_target.id;
  return jsonb_build_object(
    'household_id', p_household_id,
    'owner_member_id', v_target.id,
    'previous_owner_member_id', v_mine.id
  );
end;
$$;

-- Owner only: deletes the library with its copies, custom books, managed profiles, open loans of
-- its copies and invites. Every former member keeps an active library.
create function public.delete_household(p_household_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_users uuid[];
  v_user uuid;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if not private.is_household_member(p_household_id) then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  perform 1 from public.households h where h.id = p_household_id for update;
  if not private.is_household_owner(p_household_id) then
    raise exception 'not_household_owner' using errcode = '42501';
  end if;

  select coalesce(array_agg(m.user_id), '{}') into v_users
  from public.household_members m
  where m.household_id = p_household_id and m.user_id is not null;

  delete from public.households h where h.id = p_household_id;

  foreach v_user in array v_users loop
    perform private.ensure_active_household(v_user);
  end loop;

  return jsonb_build_object(
    'household_id', p_household_id,
    'active_household_id', private.ensure_active_household(v_me)
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Invitations
-- ---------------------------------------------------------------------------------------------

-- 10 characters of an alphabet without I, L, O, 0, 1 (31 symbols, ~49.5 bits), unbiased.
create function private.generate_invite_code() returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text := '';
  v_bytes bytea;
  v_byte integer;
  i integer;
begin
  while char_length(v_code) < 10 loop
    v_bytes := extensions.gen_random_bytes(16);
    for i in 0 .. 15 loop
      v_byte := get_byte(v_bytes, i);
      -- 248 = 8 × 31: rejecting the rest keeps every symbol equally likely.
      if v_byte < 248 and char_length(v_code) < 10 then
        v_code := v_code || substr(v_alphabet, (v_byte % 31) + 1, 1);
      end if;
    end loop;
  end loop;
  return v_code;
end;
$$;

alter table public.invites
  add column household_id uuid references public.households (id) on delete cascade,
  add column code text,
  add column revoked_at timestamptz,
  add column accepted_at timestamptz;

update public.invites set code = private.generate_invite_code() where code is null;

alter table public.invites
  alter column code set not null,
  alter column code set default private.generate_invite_code(),
  add constraint invites_code_format check (code ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{10}$'),
  -- Friend invites have no library; the others belong to one (household joined, or the lender's).
  add constraint invites_household_by_type check ((type = 'friend') = (household_id is null)),
  add constraint invites_loan_by_type check ((type in ('loan', 'gift')) = (loan_id is not null));

create unique index invites_code_idx on public.invites (code);
create index invites_created_by_idx on public.invites (created_by, created_at desc);
create index invites_household_id_idx on public.invites (household_id);
create index invites_loan_id_idx on public.invites (loan_id);

create function private.invite_status(p_invite public.invites) returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_invite.accepted_at is not null then 'accepted'
    when p_invite.revoked_at is not null then 'revoked'
    when p_invite.expires_at <= now() then 'expired'
    else 'pending'
  end;
$$;

-- The invite as its creator sees it (InviteSchema).
create function private.invite_json(p_invite public.invites) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_invite.id,
    'type', p_invite.type,
    'token', p_invite.token,
    'code', p_invite.code,
    'status', private.invite_status(p_invite),
    'expires_at', p_invite.expires_at,
    'created_at', p_invite.created_at,
    'household_id', p_invite.household_id,
    'loan_id', p_invite.loan_id
  );
$$;

-- Failed lookups of unknown tokens / codes, for the throttling.
create table private.invite_lookup_failures (
  user_id uuid not null,
  at timestamptz not null default now()
);
create index invite_lookup_failures_user_idx on private.invite_lookup_failures (user_id, at);
alter table private.invite_lookup_failures enable row level security;
revoke all on private.invite_lookup_failures from public, anon, authenticated;

create function private.check_invite_throttle() returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (
    select count(*) from private.invite_lookup_failures f
    where f.user_id = (select auth.uid()) and f.at > now() - interval '15 minutes'
  ) >= 10 then
    raise exception 'too_many_attempts' using errcode = 'PT429';
  end if;
end;
$$;

-- Records a miss and answers 404 without raising (a raise would roll the record back).
create function private.invite_not_found_response() returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.invite_lookup_failures f
  where f.user_id = (select auth.uid()) and f.at < now() - interval '1 day';
  insert into private.invite_lookup_failures (user_id) values ((select auth.uid()));
  perform set_config('response.status', '404', true);
  return jsonb_build_object(
    'code', 'PT404', 'message', 'invite_not_found', 'details', null, 'hint', null
  );
end;
$$;

-- An invite by token (48 hex) or code (case, spaces and dashes ignored); locked when asked.
create function private.find_invite(p_token_or_code text, p_lock boolean) returns public.invites
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value text := btrim(coalesce(p_token_or_code, ''));
  v_invite public.invites;
begin
  if v_value ~ '^[0-9a-f]{48}$' then
    if p_lock then
      select * into v_invite from public.invites i where i.token = v_value for update;
    else
      select * into v_invite from public.invites i where i.token = v_value;
    end if;
  else
    v_value := upper(regexp_replace(v_value, '[^A-Za-z0-9]', '', 'g'));
    if char_length(v_value) = 10 then
      if p_lock then
        select * into v_invite from public.invites i where i.code = v_value for update;
      else
        select * into v_invite from public.invites i where i.code = v_value;
      end if;
    end if;
  end if;
  return v_invite;
end;
$$;

-- Any member of a library invites someone to create an account and join it.
create function public.create_household_invite(p_household_id uuid default null) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.invites;
begin
  insert into public.invites (created_by, type, household_id)
  values ((select auth.uid()), 'household', private.resolve_household(p_household_id))
  returning * into v_invite;
  return private.invite_json(v_invite);
end;
$$;

create function public.create_friend_invite() returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.invites;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  insert into public.invites (created_by, type) values ((select auth.uid()), 'friend')
  returning * into v_invite;
  return private.invite_json(v_invite);
end;
$$;

-- What an invitation is, without accepting it: type, status, inviter's name and avatar, the
-- library name, the book of a loan / gift. Nothing else (no ids of libraries or copies).
create function public.preview_invite(p_token_or_code text) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_invite public.invites;
  v_loan public.loans;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  perform private.check_invite_throttle();
  v_invite := private.find_invite(p_token_or_code, false);
  if v_invite.id is null then
    return private.invite_not_found_response();
  end if;
  if v_invite.loan_id is not null then
    select * into v_loan from public.loans l where l.id = v_invite.loan_id;
  end if;

  return jsonb_build_object(
    'id', v_invite.id,
    'type', v_invite.type,
    'status', private.invite_status(v_invite),
    'expires_at', v_invite.expires_at,
    'is_own', v_invite.created_by = v_me,
    'accepted_by_me', v_invite.accepted_at is not null and v_invite.accepted_by = v_me,
    'inviter', (
      select jsonb_build_object('display_name', p.display_name, 'avatar_url', p.avatar_url)
      from public.profiles p where p.id = v_invite.created_by
    ),
    'household', case when v_invite.household_id is not null then (
      select jsonb_build_object(
        'name', h.name,
        'members_count', (select count(*) from public.household_members m where m.household_id = h.id)
      )
      from public.households h where h.id = v_invite.household_id
    ) end,
    'loan', case when v_loan.id is not null then jsonb_build_object(
      'type', v_loan.type,
      'due_date', v_loan.due_date,
      'note', v_loan.note,
      'book', jsonb_build_object(
        'title', v_loan.title_snapshot,
        'authors', to_jsonb(v_loan.authors_snapshot),
        'cover_url', v_loan.cover_url_snapshot
      )
    ) end
  );
end;
$$;

-- Creator only: revokes a pending invitation (idempotent). A loan / gift invite cancels its
-- pending loan.
create function public.revoke_invite(p_invite_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.invites;
begin
  select * into v_invite from public.invites i
  where i.id = p_invite_id and i.created_by = (select auth.uid())
  for update;
  if not found then
    raise exception 'invite_not_found' using errcode = 'PT404';
  end if;
  if v_invite.accepted_at is not null then
    raise exception 'invite_already_used' using errcode = 'PT409';
  end if;
  update public.invites i set revoked_at = coalesce(i.revoked_at, now())
  where i.id = v_invite.id
  returning * into v_invite;
  if v_invite.loan_id is not null then
    update public.loans l set status = 'cancelled', ended_at = now(), ended_by = (select auth.uid())
    where l.id = v_invite.loan_id and l.status = 'pending';
  end if;
  return private.invite_json(v_invite);
end;
$$;

-- Pending invitations created by the caller, newest first.
create function public.my_invites() returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    private.invite_json(i) || jsonb_build_object(
      'household_name', h.name,
      'book_title', l.title_snapshot
    )
    order by i.created_at desc, i.id
  ), '[]'::jsonb)
  from public.invites i
  left join public.households h on h.id = i.household_id
  left join public.loans l on l.id = i.loan_id
  where i.created_by = (select auth.uid())
    and i.accepted_at is null and i.revoked_at is null and i.expires_at > now();
$$;

-- ---------------------------------------------------------------------------------------------
-- Friends (the social features come in Phase 4)
-- ---------------------------------------------------------------------------------------------

create function public.my_friends() returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'user_id', p.id,
      'display_name', p.display_name,
      'avatar_url', p.avatar_url,
      'since', f.created_at
    )
    order by lower(p.display_name), p.id
  ), '[]'::jsonb)
  from public.friendships f
  join public.profiles p
    on p.id = case when f.user_a = (select auth.uid()) then f.user_b else f.user_a end
  where f.status = 'accepted'
    and (f.user_a = (select auth.uid()) or f.user_b = (select auth.uid()));
$$;

-- Ends a friendship (either direction). True when one was removed. Open loans are unchanged.
create function public.remove_friend(p_user_id uuid) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.friendships f
  where least(f.user_a, f.user_b) = least((select auth.uid()), p_user_id)
    and greatest(f.user_a, f.user_b) = greatest((select auth.uid()), p_user_id);
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- RLS: invites and friendships are read by the people concerned, written through RPCs only
-- ---------------------------------------------------------------------------------------------

revoke insert, update, delete on public.invites from authenticated;
create policy invites_select on public.invites
  for select to authenticated
  using (created_by = (select auth.uid()) or accepted_by = (select auth.uid()));

revoke insert, update, delete on public.friendships from authenticated;
create policy friendships_select on public.friendships
  for select to authenticated
  using (user_a = (select auth.uid()) or user_b = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------

revoke all on function
  public.leave_household(uuid),
  public.remove_household_member(uuid),
  public.transfer_household_ownership(uuid, uuid),
  public.delete_household(uuid),
  public.create_household_invite(uuid),
  public.create_friend_invite(),
  public.preview_invite(text),
  public.revoke_invite(uuid),
  public.my_invites(),
  public.my_friends(),
  public.remove_friend(uuid)
from public, anon;

grant execute on function
  public.leave_household(uuid),
  public.remove_household_member(uuid),
  public.transfer_household_ownership(uuid, uuid),
  public.delete_household(uuid),
  public.create_household_invite(uuid),
  public.create_friend_invite(),
  public.preview_invite(text),
  public.revoke_invite(uuid),
  public.my_invites(),
  public.my_friends(),
  public.remove_friend(uuid)
to authenticated, service_role;

revoke all on function
  private.profile_name(uuid),
  private.household_name(uuid),
  private.are_friends(uuid, uuid),
  private.befriend(uuid, uuid),
  private.ensure_active_household(uuid),
  private.generate_invite_code(),
  private.invite_status(public.invites),
  private.invite_json(public.invites),
  private.check_invite_throttle(),
  private.invite_not_found_response(),
  private.find_invite(text, boolean)
from public;

-- The code default is evaluated with the inserting role's rights.
grant execute on function private.generate_invite_code() to authenticated, service_role;
grant execute on function
  private.profile_name(uuid),
  private.household_name(uuid),
  private.invite_status(public.invites)
to authenticated, service_role;
