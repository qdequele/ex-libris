-- Phase 3 security review, push pipeline and reminders:
--   4 / 10. at most 10 push tokens per user (the oldest are evicted; a token registered again
--      moves to the caller, as a phone changes hands); attempts are counted at claim time and a
--      notification is marked `failed` once 5 claims went unacknowledged; `notify_ack` can
--      release unsent notifications without spending an attempt (per-batch acks of `notify`).
--   12. return reminders compare with `last_reminder_on` (a missed day no longer skips a
--      reminder), remind the lender side too when a loan to an app user is overdue, and writing
--      `last_reminder_on` no longer queues a library sync.

-- ---------------------------------------------------------------------------------------------
-- Push tokens: 10 per user
-- ---------------------------------------------------------------------------------------------

create or replace function public.register_push_token(p_token text, p_platform text default 'ios')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_token text := btrim(coalesce(p_token, ''));
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if v_token !~ '^Expo(nent)?PushToken\[[^]]+\]$' or char_length(v_token) > 200 then
    raise exception 'invalid_push_token' using errcode = '22023';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'invalid_platform' using errcode = '22023';
  end if;
  insert into public.push_tokens (token, user_id, platform)
  values (v_token, v_me, p_platform)
  on conflict (token) do update
    set user_id = excluded.user_id, platform = excluded.platform, updated_at = now();
  -- Keep the 10 most recently registered devices of the caller.
  delete from public.push_tokens t
  where t.user_id = v_me
    and t.token not in (
      select k.token from public.push_tokens k
      where k.user_id = v_me
      order by k.updated_at desc, k.created_at desc, k.token
      limit 10
    );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Claim / ack
-- ---------------------------------------------------------------------------------------------

create or replace function public.notify_claim(p_limit integer default 100)
returns table (
  id uuid,
  user_id uuid,
  type text,
  payload jsonb,
  created_at timestamptz,
  attempts integer,
  tokens text[]
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notifications n set push_status = 'skipped'
  where n.push_status = 'pending'
    and not exists (select 1 from public.push_tokens t where t.user_id = n.user_id);
  -- Claimed 5 times without an answer (a worker that keeps failing on them): given up.
  update public.notifications n set push_status = 'failed', push_claimed_until = null
  where n.push_status = 'pending' and n.push_attempts >= 5
    and (n.push_claimed_until is null or n.push_claimed_until <= now());

  return query
  with claimed as (
    update public.notifications n
    set push_claimed_until = now() + interval '2 minutes', push_attempts = n.push_attempts + 1
    where n.id in (
      select c.id from public.notifications c
      where c.push_status = 'pending'
        and c.push_attempts < 5
        and (c.push_claimed_until is null or c.push_claimed_until <= now())
      order by c.created_at
      limit greatest(1, least(coalesce(p_limit, 100), 500))
      for update skip locked
    )
    returning n.*
  )
  select c.id, c.user_id, c.type, c.payload, c.created_at, c.push_attempts,
    coalesce((select array_agg(t.token order by t.token) from public.push_tokens t
      where t.user_id = c.user_id), '{}')
  from claimed c
  order by c.created_at;
end;
$$;

-- `p_release`: claimed but not sent (the function stopped before their batch): back to pending
-- without spending the attempt counted by the claim.
drop function public.notify_ack(uuid[], uuid[], uuid[], text[]);
create function public.notify_ack(
  p_sent uuid[] default '{}',
  p_failed uuid[] default '{}',
  p_retry uuid[] default '{}',
  p_invalid_tokens text[] default '{}',
  p_release uuid[] default '{}'
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notifications n
  set push_status = 'sent', pushed_at = now(), push_claimed_until = null
  where n.id = any(coalesce(p_sent, '{}')) and n.push_status = 'pending';
  update public.notifications n
  set push_status = 'failed', push_claimed_until = null
  where n.id = any(coalesce(p_failed, '{}')) and n.push_status = 'pending';
  update public.notifications n
  set push_status = case when n.push_attempts >= 5 then 'failed' else 'pending' end,
      push_claimed_until = null
  where n.id = any(coalesce(p_retry, '{}')) and n.push_status = 'pending';
  update public.notifications n
  set push_attempts = greatest(n.push_attempts - 1, 0), push_claimed_until = null
  where n.id = any(coalesce(p_release, '{}')) and n.push_status = 'pending';
  delete from public.push_tokens t where t.token = any(coalesce(p_invalid_tokens, '{}'));
end;
$$;

revoke all on function public.notify_ack(uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated;
grant execute on function public.notify_ack(uuid[], uuid[], uuid[], text[], uuid[]) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Return reminders
-- ---------------------------------------------------------------------------------------------

-- Once a day at most per loan: the day before the due date (borrower with the app), then once
-- overdue and every 7 days while it stays overdue (borrower, and the lender side: the creator
-- while a member of the lending library, else its owner).
create or replace function private.queue_return_reminders() returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_loan public.loans;
  v_payload jsonb;
begin
  for v_loan in
    select l.* from public.loans l
    where l.status = 'active'
      and l.due_date is not null
      and l.last_reminder_on is distinct from current_date
      and (
        (l.due_date = current_date + 1 and l.to_user_id is not null and l.last_reminder_on is null)
        or (l.due_date < current_date and (
          l.last_reminder_on is null
          or l.last_reminder_on <= l.due_date
          or l.last_reminder_on <= current_date - 7
        ))
      )
    for update skip locked
  loop
    v_payload := jsonb_build_object(
      'loan_id', v_loan.id,
      'kind', case when v_loan.due_date >= current_date then 'due_tomorrow' else 'overdue' end,
      'due_date', v_loan.due_date,
      'book_title', v_loan.title_snapshot,
      'lender_name', private.profile_name(v_loan.created_by),
      'borrower_name', coalesce(v_loan.to_name, private.profile_name(v_loan.to_user_id))
    );
    if v_loan.to_user_id is not null then
      perform private.notify_user(v_loan.to_user_id, 'return_reminder',
        v_payload || jsonb_build_object('to_lender', false));
    end if;
    if v_loan.due_date < current_date then
      perform private.notify_user(private.loan_lender_user(v_loan), 'return_reminder',
        v_payload || jsonb_build_object('to_lender', true));
    end if;
    update public.loans l set last_reminder_on = current_date where l.id = v_loan.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- The library documents do not carry `last_reminder_on`: no sync for it alone.
create or replace function private.enqueue_loan_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_loan public.loans := case when tg_op = 'DELETE' then old else new end;
begin
  if tg_op = 'UPDATE'
    and (to_jsonb(new) - 'last_reminder_on') = (to_jsonb(old) - 'last_reminder_on')
  then
    return null;
  end if;
  insert into private.library_outbox (copy_id, household_id)
  select v_loan.copy_id, h
  from unnest(array[v_loan.from_household_id, v_loan.to_household_id,
    case when tg_op = 'UPDATE' then old.to_household_id end]) h
  where h is not null
  group by h;
  return null;
end;
$$;
