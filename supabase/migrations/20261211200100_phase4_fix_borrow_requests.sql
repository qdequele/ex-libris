-- Phase 4 security review, borrow requests (findings 1 and 9) and a Phase 3 residual gap.
--
-- 1. A request froze the copy (it counted as the copy's open loan: the owner could no longer
--    lend, give or move it) and went stale (no expiry; it survived the requester's account
--    deletion, the departure of the friend through whom the library was visible, the requester
--    joining the library; a declined friend could ask again at once). Now:
--    - a `requested` loan does not block the copy: it is not an open loan (one per copy:
--      `pending` / `active` only). Several people may ask for the same copy, one request per
--      requester and copy;
--    - when the owning side lends, offers or gives the copy (a `pending`, `active` or `completed`
--      loan, including accepting one request), moves it to another library or deletes it, every
--      other request on it is declined (`loan_declined` to each requester);
--      `respond_to_loan_request` accepts only a copy at home without pending / active loan (the
--      copy row is locked first, as `lend_copy` and `move_copy` do);
--    - a request expires after 14 days (new status `expired`, no notification), daily pg_cron job
--      `exlibris_expire_loan_requests` (skipped without pg_cron, like the other jobs);
--    - a request is cancelled when it becomes invalid: the requester joins the owning library,
--      a member leaves it (the library may no longer be visible to the requester), the
--      requester's account is deleted (before the foreign keys clear `to_user_id`); unfriending
--      and a library made private already cancelled them;
--    - after a decline by a member, the same requester cannot ask for the same copy for 7 days
--      (`request_cooldown`, PT429). An automatic decline has no cooldown.
--    `friends_with_work.can_request` is false while the caller has a request on the copy or is in
--    its cooldown. Availability is unchanged: `available` (at home, no pending / active loan) or
--    `lent`; a requested copy is `available`.
-- Phase 3 residual: when an account is deleted, its pending offers (loans / gifts it offered)
-- are cancelled and its pending invites revoked, and pending offers made to it are cancelled.
-- `loans.created_by` / `to_user_id` are cleared by the foreign keys, so the departure trigger
-- alone never matched them and the copy stayed blocked.
--
-- Errors (new): PT429 request_cooldown.

-- ---------------------------------------------------------------------------------------------
-- Statuses, one open loan per copy, one request per requester and copy
-- ---------------------------------------------------------------------------------------------

alter table public.loans drop constraint loans_status_check;
alter table public.loans add constraint loans_status_check check (
  status in (
    'requested', 'pending', 'active', 'returned', 'completed', 'cancelled', 'declined', 'expired'
  )
);

drop index public.loans_one_open_per_copy;
create unique index loans_one_open_per_copy on public.loans (copy_id)
  where status in ('pending', 'active');
create unique index loans_one_request_per_user_copy on public.loans (copy_id, to_user_id)
  where status = 'requested';
create index loans_requested_created_at_idx on public.loans (created_at)
  where status = 'requested';

-- A pending offer or an active loan (a request is not an open loan).
create or replace function private.copy_has_open_loan(p_copy_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.loans l
    where l.copy_id = p_copy_id and l.status in ('pending', 'active')
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- Cooldown after a decline
-- ---------------------------------------------------------------------------------------------

create table private.loan_request_declines (
  user_id uuid not null references auth.users (id) on delete cascade,
  copy_id uuid not null references public.copies (id) on delete cascade,
  at timestamptz not null default now(),
  primary key (user_id, copy_id)
);
create index loan_request_declines_copy_id_idx on private.loan_request_declines (copy_id);
alter table private.loan_request_declines enable row level security;

create function private.request_in_cooldown(p_user_id uuid, p_copy_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.loan_request_declines d
    where d.user_id = p_user_id and d.copy_id = p_copy_id and d.at > now() - interval '7 days'
  );
$$;

revoke all on function private.request_in_cooldown(uuid, uuid) from public;

-- ---------------------------------------------------------------------------------------------
-- Declining the other requests of a copy
-- ---------------------------------------------------------------------------------------------

-- Declines the requests of a copy (but `p_except_loan_id`): the requesters get `loan_declined`,
-- named after the caller when they belong to the owning library. No cooldown.
create function private.decline_copy_requests(p_copy_id uuid, p_except_loan_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_count integer;
begin
  update public.loans l
  set status = 'declined', ended_at = now(),
      ended_by = case when exists (
        select 1 from public.household_members m
        where m.household_id = l.from_household_id and m.user_id = v_me
      ) then v_me end
  where l.copy_id = p_copy_id and l.status = 'requested'
    and l.id is distinct from p_except_loan_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.decline_copy_requests(uuid, uuid) from public;

-- The owning side offered, lent or gave the copy (`lend_copy`, an accepted request or offer).
create function private.decline_requests_on_loan() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.decline_copy_requests(new.copy_id, new.id);
  return null;
end;
$$;

revoke all on function private.decline_requests_on_loan() from public;

create trigger loans_decline_requests after insert or update of status on public.loans
  for each row when (new.status in ('pending', 'active', 'completed'))
  execute function private.decline_requests_on_loan();

-- The copy moved to another library (`move_copy`, an accepted gift) or is deleted.
create function private.decline_requests_on_copy() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform private.decline_copy_requests(old.id, null);
    return old;
  end if;
  perform private.decline_copy_requests(new.id, null);
  return null;
end;
$$;

revoke all on function private.decline_requests_on_copy() from public;

create trigger copies_decline_requests_on_move after update of household_id on public.copies
  for each row when (new.household_id is distinct from old.household_id)
  execute function private.decline_requests_on_copy();
create trigger copies_decline_requests_on_delete before delete on public.copies
  for each row execute function private.decline_requests_on_copy();

-- ---------------------------------------------------------------------------------------------
-- Cancelling requests that became invalid
-- ---------------------------------------------------------------------------------------------

-- The requester joins the owning library; a member leaves it (its friends may no longer see it).
create function private.cancel_requests_on_membership() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.user_id is not null then
      update public.loans l set status = 'cancelled', ended_at = now()
      where l.status = 'requested' and l.to_user_id = new.user_id
        and l.from_household_id = new.household_id;
    end if;
  elsif old.user_id is not null then
    perform private.cancel_invisible_requests(null, old.household_id);
  end if;
  return null;
end;
$$;

revoke all on function private.cancel_requests_on_membership() from public;

create trigger household_members_cancel_requests after insert or delete on public.household_members
  for each row execute function private.cancel_requests_on_membership();

-- Account deletion, before the foreign keys clear `loans.created_by` / `to_user_id` and delete the
-- account's invites: its requests, the offers made to it and the offers it made are cancelled,
-- its pending invites revoked.
create function private.withdraw_deleted_account_loans() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.loans l set status = 'cancelled', ended_at = now()
  where l.status in ('requested', 'pending')
    and (l.to_user_id = old.id or (l.created_by = old.id and l.status = 'pending'));
  update public.invites i set revoked_at = now()
  where i.created_by = old.id and i.accepted_at is null and i.revoked_at is null;
  return old;
end;
$$;

revoke all on function private.withdraw_deleted_account_loans() from public;

create trigger on_auth_user_deleting before delete on auth.users
  for each row execute function private.withdraw_deleted_account_loans();

-- ---------------------------------------------------------------------------------------------
-- Expiry
-- ---------------------------------------------------------------------------------------------

-- Requests older than 14 days become `expired`. Called daily by pg_cron.
create function private.expire_loan_requests() returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.loans l set status = 'expired', ended_at = now()
  where l.status = 'requested' and l.created_at < now() - interval '14 days';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.expire_loan_requests() from public;

-- ---------------------------------------------------------------------------------------------
-- Requests
-- ---------------------------------------------------------------------------------------------

-- Asks to borrow a copy of a friend's library: `p_copy_id`, or a copy at home of `p_work_key` in
-- `p_household_id` (the one the caller already asked for, else one not in cooldown). Asking
-- again for the same copy returns the open request.
create or replace function public.request_loan(
  p_copy_id uuid default null,
  p_household_id uuid default null,
  p_work_key text default null,
  p_note text default null,
  p_to_household_id uuid default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_copy_id uuid := p_copy_id;
  v_copy public.copies;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_to uuid;
  v_loan public.loans;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if v_copy_id is null then
    if p_work_key is null or not private.is_valid_work_key(p_work_key) then
      raise exception 'invalid_work_key' using errcode = '22023';
    end if;
    if p_household_id is null or not private.library_visible_to(p_household_id, v_me) then
      raise exception 'copy_not_found' using errcode = 'PT404';
    end if;
    select c.id into v_copy_id from public.copies c
    where c.household_id = p_household_id and c.work_key = p_work_key and c.status = 'home'
      and not private.copy_has_open_loan(c.id)
    order by
      exists (
        select 1 from public.loans l
        where l.copy_id = c.id and l.to_user_id = v_me and l.status = 'requested'
      ) desc,
      private.request_in_cooldown(v_me, c.id),
      c.created_at, c.id
    limit 1;
    if v_copy_id is null then
      if exists (
        select 1 from public.copies c
        where c.household_id = p_household_id and c.work_key = p_work_key
          and c.status <> 'given_away'
      ) then
        raise exception 'copy_not_available' using errcode = 'PT409';
      end if;
      raise exception 'copy_not_found' using errcode = 'PT404';
    end if;
  end if;

  select * into v_copy from public.copies c where c.id = v_copy_id for update;
  if not found or v_copy.status = 'given_away' then
    raise exception 'copy_not_found' using errcode = 'PT404';
  end if;
  if private.is_household_member(v_copy.household_id) then
    raise exception 'own_copy' using errcode = '22023';
  end if;
  if not private.library_visible_to(v_copy.household_id, v_me) then
    raise exception 'copy_not_found' using errcode = 'PT404';
  end if;
  if char_length(v_note) > 500 then
    raise exception 'invalid_note' using errcode = '22023';
  end if;
  v_to := private.resolve_household(p_to_household_id);

  select * into v_loan from public.loans l
  where l.copy_id = v_copy.id and l.to_user_id = v_me and l.status = 'requested';
  if found then
    return private.loan_json(v_loan, v_me);
  end if;
  if v_copy.status <> 'home' or private.copy_has_open_loan(v_copy.id) then
    raise exception 'copy_not_available' using errcode = 'PT409';
  end if;
  if private.request_in_cooldown(v_me, v_copy.id) then
    raise exception 'request_cooldown' using errcode = 'PT429';
  end if;
  perform private.check_rate('loan_request', 20, interval '1 day');

  insert into public.loans (
    copy_id, type, from_household_id, to_user_id, to_household_id, status, note, created_by,
    title_snapshot, authors_snapshot, cover_url_snapshot, work_key
  ) values (
    v_copy.id, 'loan', v_copy.household_id, v_me, v_to, 'requested', v_note, null,
    v_copy.title_snapshot, v_copy.authors_snapshot, private.public_cover(v_copy.cover_url_snapshot),
    v_copy.work_key
  )
  returning * into v_loan;
  return private.loan_json(v_loan, v_me);
exception
  when unique_violation then
    raise exception 'copy_not_available' using errcode = 'PT409';
end;
$$;

-- A member of the owning library answers a request. Accepting (optional `p_due_date`) lends the
-- copy, which must be at home without pending / active loan: the caller becomes the lender and
-- the other requests on the copy are declined. Declining starts the requester's 7-day cooldown on
-- this copy. Answering again the same way returns the loan unchanged.
create or replace function public.respond_to_loan_request(
  p_loan_id uuid,
  p_accept boolean,
  p_due_date date default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_copy_id uuid;
  v_loan public.loans;
  v_copy public.copies;
  v_to uuid;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  -- The copy first, then the loan: the order of lend_copy / move_copy (copy, then its loans).
  select l.copy_id into v_copy_id from public.loans l where l.id = p_loan_id;
  if v_copy_id is not null then
    perform 1 from public.copies c where c.id = v_copy_id for update;
  end if;
  select * into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found or not private.is_household_member(v_loan.from_household_id) then
    raise exception 'loan_not_found' using errcode = 'PT404';
  end if;
  if v_loan.status <> 'requested' then
    if v_loan.invite_id is null
      and ((p_accept and v_loan.created_by is not null and v_loan.status in ('active', 'returned'))
        or (not coalesce(p_accept, true) and v_loan.status = 'declined'))
    then
      return private.loan_json(v_loan, v_me);
    end if;
    raise exception 'invalid_loan_state' using errcode = 'PT409';
  end if;

  if not coalesce(p_accept, false) then
    update public.loans l set status = 'declined', ended_at = now(), ended_by = v_me
    where l.id = v_loan.id
    returning * into v_loan;
    if v_loan.to_user_id is not null then
      insert into private.loan_request_declines (user_id, copy_id)
      values (v_loan.to_user_id, v_loan.copy_id)
      on conflict (user_id, copy_id) do update set at = now();
    end if;
    return private.loan_json(v_loan, v_me);
  end if;

  if p_due_date is not null and p_due_date < current_date then
    raise exception 'invalid_due_date' using errcode = '22023';
  end if;
  -- Still a friend's library for the borrower, who is not a member of it.
  if v_loan.to_user_id is null
    or not private.library_visible_to(v_loan.from_household_id, v_loan.to_user_id)
    or exists (
      select 1 from public.household_members m
      where m.household_id = v_loan.from_household_id and m.user_id = v_loan.to_user_id
    )
  then
    raise exception 'invalid_loan_state' using errcode = 'PT409';
  end if;
  select * into v_copy from public.copies c where c.id = v_loan.copy_id;
  if v_copy.status <> 'home' or v_copy.household_id <> v_loan.from_household_id
    or private.copy_has_open_loan(v_copy.id)
  then
    raise exception 'copy_not_available' using errcode = 'PT409';
  end if;
  -- The borrower's library, or their active one if they left it.
  v_to := case
    when exists (
      select 1 from public.household_members m
      where m.household_id = v_loan.to_household_id and m.user_id = v_loan.to_user_id
    ) then v_loan.to_household_id
    else private.ensure_active_household(v_loan.to_user_id)
  end;

  update public.loans l set created_by = v_me, due_date = p_due_date where l.id = v_loan.id;
  v_loan := private.accept_loan(v_loan.id, v_to);
  return private.loan_json(v_loan, v_me);
exception
  when unique_violation then
    raise exception 'copy_not_available' using errcode = 'PT409';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Who among my friends has this book: can_request
-- ---------------------------------------------------------------------------------------------

create or replace function public.friends_with_work(p_work_key text) returns jsonb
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
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'household_id', c.household_id,
      'library_name', h.name,
      'friends', (private.friend_library_json(c.household_id)) -> 'friends',
      'copy_id', c.id,
      'title', c.title_snapshot,
      'authors', to_jsonb(c.authors_snapshot),
      'cover_url', private.public_cover(c.cover_url_snapshot),
      'availability', private.copy_availability(c),
      'can_request', c.status = 'home'
        and not private.copy_has_open_loan(c.id)
        and not exists (
          select 1 from public.loans l
          where l.copy_id = c.id and l.to_user_id = v_me and l.status = 'requested'
        )
        and not private.request_in_cooldown(v_me, c.id),
      'my_request', (
        select jsonb_build_object('loan_id', l.id, 'status', l.status)
        from public.loans l
        where l.copy_id = c.id and l.to_user_id = v_me
          and l.status in ('requested', 'pending', 'active')
        order by l.created_at desc
        limit 1
      )
    ) order by lower(h.name), h.id, c.created_at, c.id)
    from public.copies c
    join public.households h on h.id = c.household_id
    where c.work_key = p_work_key
      and c.status <> 'given_away'
      and c.household_id = any(private.visible_friend_household_ids())
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- my_loans: expired requests in the history
-- ---------------------------------------------------------------------------------------------

create or replace function public.my_loans() returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select (select auth.uid()) as id, private.my_household_ids() as households
  )
  select jsonb_build_object(
    'lent', coalesce((
      select jsonb_agg(private.loan_json(l, me.id) order by l.created_at desc, l.id)
      from public.loans l
      where l.from_household_id = any(me.households)
        and l.status in ('requested', 'pending', 'active')
    ), '[]'::jsonb),
    'borrowed', coalesce((
      select jsonb_agg(private.loan_json(l, me.id) order by l.created_at desc, l.id)
      from public.loans l
      where not (l.from_household_id = any(me.households))
        and (
          (l.to_user_id = me.id and l.status in ('requested', 'pending', 'active'))
          or (l.status = 'active' and l.to_household_id = any(me.households))
        )
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(private.loan_json(h, me.id) order by h.ended_at desc nulls last, h.id)
      from (
        select l.* from public.loans l
        where l.status in ('returned', 'completed', 'cancelled', 'declined', 'expired')
          and (
            l.from_household_id = any(me.households)
            or l.to_user_id = me.id
            or l.to_household_id = any(me.households)
          )
        order by l.ended_at desc nulls last, l.id
        limit 100
      ) h
    ), '[]'::jsonb)
  )
  from me;
$$;

-- ---------------------------------------------------------------------------------------------
-- Daily expiry job
-- ---------------------------------------------------------------------------------------------

do $do$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron is not available: borrow requests do not expire';
    return;
  end if;
  begin
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule(
      'exlibris_expire_loan_requests',
      '30 7 * * *',
      'select private.expire_loan_requests()'
    );
  exception when others then
    raise warning 'borrow request expiry not scheduled: %', sqlerrm;
  end;
end
$do$;

notify pgrst, 'reload schema';
