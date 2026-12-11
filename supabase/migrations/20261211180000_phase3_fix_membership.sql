-- Phase 3 security review, membership:
--   1. transfer_household_ownership checked the caller before the lock and compared a role that
--      could be NULL (caller removed meanwhile): every membership RPC now locks the library first,
--      then re-reads the rows it relies on and treats "not found" explicitly. A partial unique
--      index keeps one owner per library whatever happens.
--   5. the owner's account deleted, the oldest remaining member with an account becomes owner.
--   6. invite lookups refuse a read-only transaction (a GET /rpc would roll the throttle record
--      back) and serialise the throttle per user with an advisory lock.

-- ---------------------------------------------------------------------------------------------
-- 1. One owner per library
-- ---------------------------------------------------------------------------------------------

-- The transfer demotes the owner before promoting the new one (two statements), so a plain
-- (non-deferred) unique index is compatible with it.
create unique index household_members_one_owner
  on public.household_members (household_id) where role = 'owner';

create or replace function public.transfer_household_ownership(p_household_id uuid, p_member_id uuid)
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
  -- Lock first: every check below reads the state after concurrent membership changes.
  perform 1 from public.households h where h.id = p_household_id for update;
  select * into v_mine from public.household_members m
  where m.household_id = p_household_id and m.user_id = v_me;
  if not found then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  if v_mine.role is distinct from 'owner' then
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

-- The target is read again after the lock (it may have left or become owner meanwhile).
create or replace function public.remove_household_member(p_member_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_household_id uuid;
  v_target public.household_members;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select m.household_id into v_household_id from public.household_members m where m.id = p_member_id;
  if v_household_id is null or not private.is_household_member(v_household_id) then
    raise exception 'member_not_found' using errcode = 'PT404';
  end if;
  perform 1 from public.households h where h.id = v_household_id for update;
  select * into v_target from public.household_members m
  where m.id = p_member_id and m.household_id = v_household_id;
  if not found then
    raise exception 'member_not_found' using errcode = 'PT404';
  end if;
  if not exists (
    select 1 from public.household_members m
    where m.household_id = v_household_id and m.user_id = v_me and m.role = 'owner'
  ) then
    raise exception 'not_household_owner' using errcode = '42501';
  end if;
  if v_target.user_id = v_me then
    raise exception 'cannot_remove_self' using errcode = '22023';
  end if;
  if v_target.role is distinct from 'member' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  delete from public.household_members m where m.id = v_target.id;
  if v_target.user_id is not null then
    perform private.ensure_active_household(v_target.user_id);
  end if;
  return jsonb_build_object('member_id', v_target.id, 'household_id', v_target.household_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 5. A library keeps an owner when its owner's account is deleted
-- ---------------------------------------------------------------------------------------------
-- (leave_household refuses an owner while other accounts remain, remove_household_member never
-- removes the owner: only an account deletion removes an owner with other accounts left.)

create or replace function private.delete_household_without_users() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.user_id is null then
    return null;
  end if;
  if not exists (
    select 1 from public.household_members m
    where m.household_id = old.household_id and m.user_id is not null
  ) then
    delete from public.households h where h.id = old.household_id;
  elsif old.role = 'owner' and not exists (
    select 1 from public.household_members m
    where m.household_id = old.household_id and m.role = 'owner'
  ) then
    update public.household_members m set role = 'owner'
    where m.id = (
      select o.id from public.household_members o
      where o.household_id = old.household_id and o.user_id is not null
      order by o.created_at, o.id
      limit 1
    );
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. Invite lookups: never read-only, throttle serialised per user
-- ---------------------------------------------------------------------------------------------
-- A GET /rpc runs in a read-only transaction: the miss could not be recorded, so a client could
-- probe codes without limit. preview_invite / accept_invite are VOLATILE (PostgREST answers 405
-- to a GET of a volatile function) and refuse a read-only transaction explicitly anyway.

create or replace function private.check_invite_throttle() returns void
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
  -- Concurrent lookups of one user count one after the other.
  perform pg_advisory_xact_lock(hashtextextended('exlibris.invite_throttle:' || v_me::text, 0));
  if (
    select count(*) from private.invite_lookup_failures f
    where f.user_id = v_me and f.at > now() - interval '15 minutes'
  ) >= 10 then
    raise exception 'too_many_attempts' using errcode = 'PT429';
  end if;
end;
$$;

alter function public.preview_invite(text) volatile;
alter function public.accept_invite(text, uuid) volatile;
