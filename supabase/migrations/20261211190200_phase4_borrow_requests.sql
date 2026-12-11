-- Phase 4 (3/3): "Qui parmi mes amis a ce livre ?" and borrow requests.
--
-- `friends_with_work(p_work_key)`: the copies of a work in the friends' libraries the caller can
-- see (not given away), with the library, the caller's friends in it, the availability, whether
-- the caller can ask for it, and the caller's own open request / loan of it.
--
-- A borrow request is a loan (type 'loan') in the new status 'requested', from the would-be
-- borrower (`to_user_id`, into `to_household_id`, one of their libraries) to the library that
-- owns the copy (`from_household_id`); `created_by` stays null until a member of that library
-- answers. It counts as the copy's open loan (one per copy).
--   request_loan               the borrower asks (copy visible to them as a friend's)
--   respond_to_loan_request    a member of the owning library accepts (→ 'active', copy
--                              `lent_out`, that member is the lender) or declines (→ 'declined')
--   cancel_loan_request        the borrower withdraws it (→ 'cancelled')
-- Notifications: `loan_requested` to every account member of the owning library, then the
-- existing `loan_accepted` / `loan_declined` to the borrower. `my_loans` lists requests in `lent`
-- (incoming, for the owning library) and `borrowed` (outgoing).
-- Unfriending, or a library becoming 'private', cancels the requests that are no longer visible
-- (a request is also re-checked when accepted). Open (active) loans survive unfriending.
-- Throttle: 20 requests per user per day (PT429).
--
-- Errors:
--   42501 (403) not_authenticated, not_a_household_member
--   22023 (400) own_copy, invalid_note, invalid_due_date, invalid_work_key
--   25006 (405) read_only_transaction
--   PT404       copy_not_found, loan_not_found
--   PT409       copy_not_available, invalid_loan_state
--   PT429       too_many_attempts

-- ---------------------------------------------------------------------------------------------
-- The 'requested' status
-- ---------------------------------------------------------------------------------------------

alter table public.loans drop constraint loans_status_check;
alter table public.loans add constraint loans_status_check check (
  status in ('requested', 'pending', 'active', 'returned', 'completed', 'cancelled', 'declined')
);

drop index public.loans_one_open_per_copy;
create unique index loans_one_open_per_copy on public.loans (copy_id)
  where status in ('requested', 'pending', 'active');

create or replace function private.copy_has_open_loan(p_copy_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.loans l
    where l.copy_id = p_copy_id and l.status in ('requested', 'pending', 'active')
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- Requests
-- ---------------------------------------------------------------------------------------------

-- Asks to borrow a copy of a friend's library: `p_copy_id`, or the first available copy of
-- `p_work_key` in `p_household_id`. Into `p_to_household_id` (default: the active library).
create function public.request_loan(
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
    order by c.created_at, c.id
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
  if v_copy.status <> 'home' or private.copy_has_open_loan(v_copy.id) then
    raise exception 'copy_not_available' using errcode = 'PT409';
  end if;
  perform private.check_rate('loan_request', 20, interval '1 day');

  insert into public.loans (
    copy_id, type, from_household_id, to_user_id, to_household_id, status, note, created_by,
    title_snapshot, authors_snapshot, cover_url_snapshot, work_key
  ) values (
    v_copy.id, 'loan', v_copy.household_id, v_me, v_to, 'requested', v_note, null,
    v_copy.title_snapshot, v_copy.authors_snapshot, v_copy.cover_url_snapshot,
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
-- copy: the caller becomes the lender. Answering again the same way returns the loan unchanged.
create function public.respond_to_loan_request(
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
  v_loan public.loans;
  v_copy public.copies;
  v_to uuid;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select * into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found or not private.is_household_member(v_loan.from_household_id) then
    raise exception 'loan_not_found' using errcode = 'PT404';
  end if;
  if v_loan.status <> 'requested' then
    if v_loan.created_by is not null and v_loan.invite_id is null
      and ((p_accept and v_loan.status in ('active', 'returned'))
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
  select * into v_copy from public.copies c where c.id = v_loan.copy_id for update;
  if v_copy.status <> 'home' or v_copy.household_id <> v_loan.from_household_id then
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
end;
$$;

-- The borrower withdraws their request. Idempotent.
create function public.cancel_loan_request(p_loan_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_loan public.loans;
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
  return private.loan_json(v_loan, v_me);
end;
$$;

-- Cancels the requests no longer visible to their borrower (unfriending, library made private).
create function private.cancel_invisible_requests(p_user_ids uuid[], p_household_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.loans l
  set status = 'cancelled', ended_at = now()
  where l.status = 'requested'
    and (p_user_ids is null or l.to_user_id = any(p_user_ids))
    and (p_household_id is null or l.from_household_id = p_household_id)
    and not private.library_visible_to(l.from_household_id, l.to_user_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.cancel_invisible_requests(uuid[], uuid) from public;

create function private.cancel_requests_on_unfriend() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'accepted' then
    perform private.cancel_invisible_requests(array[old.user_a, old.user_b], null);
  end if;
  return null;
end;
$$;

create trigger friendships_cancel_requests after delete on public.friendships
  for each row execute function private.cancel_requests_on_unfriend();

create function private.cancel_requests_on_private() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.friends_visibility = 'private' and old.friends_visibility <> 'private' then
    perform private.cancel_invisible_requests(null, new.id);
  end if;
  return null;
end;
$$;

create trigger households_cancel_requests after update of friends_visibility on public.households
  for each row execute function private.cancel_requests_on_private();

-- ---------------------------------------------------------------------------------------------
-- Who among my friends has this book
-- ---------------------------------------------------------------------------------------------

create function public.friends_with_work(p_work_key text) returns jsonb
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
      'can_request', c.status = 'home' and not private.copy_has_open_loan(c.id),
      'my_request', (
        select jsonb_build_object('loan_id', l.id, 'status', l.status)
        from public.loans l
        where l.copy_id = c.id and l.to_user_id = v_me
          and l.status in ('requested', 'pending', 'active')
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
-- my_loans: requests in both directions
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
        where l.status in ('returned', 'completed', 'cancelled', 'declined')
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
-- Notifications
-- ---------------------------------------------------------------------------------------------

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

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------

revoke all on function
  public.request_loan(uuid, uuid, text, text, uuid),
  public.respond_to_loan_request(uuid, boolean, date),
  public.cancel_loan_request(uuid),
  public.friends_with_work(text)
from public, anon;
grant execute on function
  public.request_loan(uuid, uuid, text, text, uuid),
  public.respond_to_loan_request(uuid, boolean, date),
  public.cancel_loan_request(uuid),
  public.friends_with_work(text)
to authenticated;
