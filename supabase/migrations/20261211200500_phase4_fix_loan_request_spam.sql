-- Phase 4 security re-check, `loan_requested` notification spam.
--
-- request_loan -> cancel_loan_request -> request_loan notified every account member of the
-- owning library each time (up to the 20 requests a day of the throttle), and an expired request
-- could be made again at once. Now, as for friend requests:
--   - the members of a library are told of requests from the same person at most 3 times in 30
--     days (`private.loan_request_notices`); later requests are created, without notification;
--   - after `cancel_loan_request`, the requester cannot ask that library for that book again for
--     24 hours (`too_many_attempts`, PT429, as after withdrawing a friend request;
--     `friends_with_work.can_request` false meanwhile). Other cancellations (unfriending, library
--     made private, ...) and expiry start no cooldown.
-- The decline cooldown keeps `request_cooldown` (7 days).

create table private.loan_request_cancels (
  user_id uuid not null references auth.users (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  work_key text not null,
  at timestamptz not null default now(),
  primary key (user_id, household_id, work_key)
);
create index loan_request_cancels_household_id_idx on private.loan_request_cancels (household_id);
alter table private.loan_request_cancels enable row level security;

-- `loan_requested` notices about one requester sent to one library: at most 3 per 30 days.
create table private.loan_request_notices (
  user_id uuid not null references auth.users (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  at timestamptz not null default now()
);
create index loan_request_notices_pair_idx on private.loan_request_notices (user_id, household_id, at);
create index loan_request_notices_household_id_idx on private.loan_request_notices (household_id);
alter table private.loan_request_notices enable row level security;

-- ---------------------------------------------------------------------------------------------
-- Cooldowns
-- ---------------------------------------------------------------------------------------------

-- A member of the copy's library declined `p_user_id`'s request for the same work < 7 days ago.
create function private.request_declined_recently(p_user_id uuid, p_copy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.copies c
    join private.loan_request_declines d
      on d.household_id = c.household_id and d.work_key = c.work_key
    where c.id = p_copy_id and d.user_id = p_user_id and d.at > now() - interval '7 days'
  );
$$;

-- `p_user_id` withdrew a request for the same work to the copy's library < 24 hours ago.
create function private.request_cancelled_recently(p_user_id uuid, p_copy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.copies c
    join private.loan_request_cancels x
      on x.household_id = c.household_id and x.work_key = c.work_key
    where c.id = p_copy_id and x.user_id = p_user_id and x.at > now() - interval '24 hours'
  );
$$;

revoke all on function private.request_declined_recently(uuid, uuid) from public;
revoke all on function private.request_cancelled_recently(uuid, uuid) from public;

-- Either cooldown (`friends_with_work.can_request`, the copy `request_loan` picks for a work).
create or replace function private.request_in_cooldown(p_user_id uuid, p_copy_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.request_declined_recently(p_user_id, p_copy_id)
    or private.request_cancelled_recently(p_user_id, p_copy_id);
$$;

-- ---------------------------------------------------------------------------------------------
-- Requests
-- ---------------------------------------------------------------------------------------------

-- As in `20261211200100_phase4_fix_borrow_requests.sql`; asking again within 24 hours of
-- withdrawing a request for the book is `too_many_attempts`.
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
  if private.request_declined_recently(v_me, v_copy.id) then
    raise exception 'request_cooldown' using errcode = 'PT429';
  end if;
  if private.request_cancelled_recently(v_me, v_copy.id) then
    raise exception 'too_many_attempts' using errcode = 'PT429';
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

-- The borrower withdraws their request. Idempotent. Asking that library for that book again is
-- blocked for 24 hours.
create or replace function public.cancel_loan_request(p_loan_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_loan public.loans;
  v_work_key text;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select * into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found or v_loan.to_user_id is distinct from v_me then
    raise exception 'loan_not_found' using errcode = 'PT404';
  end if;
  if v_loan.status = 'cancelled' and v_loan.ended_by = v_me then
    return private.loan_json(v_loan, v_me);
  end if;
  if v_loan.status <> 'requested' then
    raise exception 'invalid_loan_state' using errcode = 'PT409';
  end if;
  update public.loans l set status = 'cancelled', ended_at = now(), ended_by = v_me
  where l.id = v_loan.id
  returning * into v_loan;
  v_work_key := coalesce(
    v_loan.work_key,
    (select c.work_key from public.copies c where c.id = v_loan.copy_id)
  );
  if v_work_key is not null then
    insert into private.loan_request_cancels (user_id, household_id, work_key)
    values (v_me, v_loan.from_household_id, v_work_key)
    on conflict (user_id, household_id, work_key) do update set at = now();
  end if;
  return private.loan_json(v_loan, v_me);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Notifications: `loan_requested` capped per requester and library
-- ---------------------------------------------------------------------------------------------

-- As in `20261211190200_phase4_borrow_requests.sql`, but for the cap.
create or replace function private.notify_loan_change() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text := case when tg_op = 'UPDATE' then old.status end;
  v_lender_side boolean;
  v_member uuid;
begin
  if new.status is not distinct from v_old then
    return null;
  end if;

  if new.status = 'requested' then
    -- At most 3 `loan_requested` notices per requester and library in 30 days.
    delete from private.loan_request_notices n
    where n.user_id = new.to_user_id and n.household_id = new.from_household_id
      and n.at <= now() - interval '30 days';
    if new.to_user_id is not null and (
      select count(*) from private.loan_request_notices n
      where n.user_id = new.to_user_id and n.household_id = new.from_household_id
    ) < 3 then
      insert into private.loan_request_notices (user_id, household_id)
      values (new.to_user_id, new.from_household_id);
      for v_member in
        select m.user_id from public.household_members m
        where m.household_id = new.from_household_id and m.user_id is not null
      loop
        perform private.notify_user(v_member, 'loan_requested', jsonb_build_object(
          'loan_id', new.id,
          'by_name', private.profile_name(new.to_user_id),
          'book_title', new.title_snapshot,
          'household_name', private.household_name(new.from_household_id)
        ));
      end loop;
    end if;
  elsif v_old = 'requested' and new.status in ('active', 'declined') and new.to_user_id is not null then
    perform private.notify_user(
      new.to_user_id,
      case when new.status = 'active' then 'loan_accepted' else 'loan_declined' end,
      jsonb_build_object(
        'loan_id', new.id,
        'loan_type', new.type,
        'by_name', private.profile_name(coalesce(new.created_by, new.ended_by)),
        'book_title', new.title_snapshot
      )
    );
  elsif new.status = 'pending' and new.to_user_id is not null
    and (tg_op = 'INSERT' or old.to_user_id is null) and new.invite_id is null
  then
    perform private.notify_user(new.to_user_id, 'loan_received', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'from_name', private.profile_name(new.created_by),
      'book_title', new.title_snapshot,
      'due_date', new.due_date
    ));
  elsif v_old = 'pending' and new.status in ('active', 'completed') then
    perform private.notify_user(private.loan_lender_user(new), 'loan_accepted', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'by_name', private.profile_name(new.to_user_id),
      'book_title', new.title_snapshot
    ));
  elsif v_old = 'pending' and new.status = 'declined' then
    perform private.notify_user(private.loan_lender_user(new), 'loan_declined', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'by_name', private.profile_name(new.to_user_id),
      'book_title', new.title_snapshot
    ));
  elsif v_old = 'active' and new.status = 'returned' then
    v_lender_side := exists (
      select 1 from public.household_members m
      where m.household_id = new.from_household_id and m.user_id = new.ended_by
    );
    perform private.notify_user(
      case when v_lender_side then new.to_user_id else private.loan_lender_user(new) end,
      'loan_returned',
      jsonb_build_object(
        'loan_id', new.id,
        'by_name', private.profile_name(new.ended_by),
        'book_title', new.title_snapshot
      )
    );
  end if;
  return null;
end;
$$;

notify pgrst, 'reload schema';
