-- Phase 4 security re-check, cooldown after a declined borrow request.
--
-- The 7-day cooldown after a member declines a request was keyed on the copy: asking by work
-- (`request_loan(p_household_id, p_work_key)`) picked the owner's other copy of the same book,
-- and asking for that copy by id worked too. The cooldown is now keyed on (requester, library,
-- work): a decline blocks asking that library for that book for 7 days, by copy id or by work key
-- (`request_cooldown`, PT429; `friends_with_work.can_request` false for every copy of the book in
-- that library). Another library's copy of the book stays askable.

alter table private.loan_request_declines
  add column household_id uuid references public.households (id) on delete cascade,
  add column work_key text;

update private.loan_request_declines d
set household_id = c.household_id, work_key = c.work_key
from public.copies c
where c.id = d.copy_id;

-- The latest decline per requester, library and work.
delete from private.loan_request_declines d
where d.household_id is null
  or exists (
    select 1 from private.loan_request_declines e
    where e.user_id = d.user_id and e.household_id = d.household_id and e.work_key = d.work_key
      and (e.at, e.copy_id) > (d.at, d.copy_id)
  );

alter table private.loan_request_declines drop constraint loan_request_declines_pkey;
drop index private.loan_request_declines_copy_id_idx;
alter table private.loan_request_declines drop column copy_id;
alter table private.loan_request_declines
  alter column household_id set not null,
  alter column work_key set not null,
  add primary key (user_id, household_id, work_key);
create index loan_request_declines_household_id_idx
  on private.loan_request_declines (household_id);

-- `p_user_id` asking for the copy `p_copy_id` is in the 7-day cooldown of a decline of the same
-- work by the copy's library.
create or replace function private.request_in_cooldown(p_user_id uuid, p_copy_id uuid)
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

-- As in `20261211200100_phase4_fix_borrow_requests.sql`; a decline records the cooldown on the
-- library and work.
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
  v_work_key text;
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
    v_work_key := coalesce(
      v_loan.work_key,
      (select c.work_key from public.copies c where c.id = v_loan.copy_id)
    );
    if v_loan.to_user_id is not null and v_work_key is not null then
      insert into private.loan_request_declines (user_id, household_id, work_key)
      values (v_loan.to_user_id, v_loan.from_household_id, v_work_key)
      on conflict (user_id, household_id, work_key) do update set at = now();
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

notify pgrst, 'reload schema';
