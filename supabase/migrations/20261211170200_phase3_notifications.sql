-- Phase 3 (3/3): notifications and push tokens.
--
-- `notifications` holds one row per recipient, written by triggers (invite accepted, someone
-- joined a library, loan / gift offered, accepted, declined, returned) and by the daily return
-- reminder. The app reads its own rows (RLS) and sets `read_at`. Each insert wakes the `notify`
-- Edge Function (pg_net, same Vault secret as the library sync), which pushes pending rows
-- through Expo and drops device tokens Expo no longer knows. pg_cron retries every minute and
-- queues the reminders every morning; without pg_cron neither runs (like the library sync).
--
-- Errors: 42501 (403) not_authenticated; 22023 (400) invalid_push_token, invalid_platform.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table public.push_tokens (
  token text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  platform text not null check (platform in ('ios', 'android')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index push_tokens_user_id_idx on public.push_tokens (user_id);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in (
    'invite_accepted', 'household_joined', 'loan_received', 'loan_accepted', 'loan_declined',
    'loan_returned', 'return_reminder'
  )),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  push_status text not null default 'pending'
    check (push_status in ('pending', 'sent', 'skipped', 'failed')),
  push_attempts integer not null default 0,
  push_claimed_until timestamptz,
  pushed_at timestamptz
);
create index notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index notifications_push_pending_idx on public.notifications (created_at)
  where push_status = 'pending';

alter table public.push_tokens enable row level security;
alter table public.notifications enable row level security;
revoke all on public.push_tokens, public.notifications from anon;
revoke insert, update, delete on public.push_tokens from authenticated;
revoke insert, update, delete on public.notifications from authenticated;
grant update (read_at) on public.notifications to authenticated;

create policy push_tokens_select on public.push_tokens
  for select to authenticated using (user_id = (select auth.uid()));
create policy notifications_select on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy notifications_update on public.notifications
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- App RPCs
-- ---------------------------------------------------------------------------------------------

-- Registers the device's Expo push token for the caller (moves it from another account).
create function public.register_push_token(p_token text, p_platform text default 'ios')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := btrim(coalesce(p_token, ''));
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if v_token !~ '^Expo(nent)?PushToken\[[^]]+\]$' or char_length(v_token) > 200 then
    raise exception 'invalid_push_token' using errcode = '22023';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'invalid_platform' using errcode = '22023';
  end if;
  insert into public.push_tokens (token, user_id, platform)
  values (v_token, (select auth.uid()), p_platform)
  on conflict (token) do update
    set user_id = excluded.user_id, platform = excluded.platform, updated_at = now();
end;
$$;

-- On sign-out. True when the caller had this token.
create function public.unregister_push_token(p_token text) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.push_tokens t
  where t.token = btrim(coalesce(p_token, '')) and t.user_id = (select auth.uid());
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- Marks the given notifications (or all) of the caller as read. Returns how many changed.
create function public.mark_notifications_read(p_ids uuid[] default null) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.notifications n set read_at = now()
  where n.user_id = (select auth.uid())
    and n.read_at is null
    and (p_ids is null or n.id = any(p_ids));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Triggers that write notifications
-- ---------------------------------------------------------------------------------------------

create function private.notify_user(p_user_id uuid, p_type text, p_payload jsonb) returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (user_id, type, payload)
  select p_user_id, p_type, p_payload
  where p_user_id is not null;
$$;

-- A friend invite accepted: its creator is told. (Household invites tell every member through
-- `household_joined`; loan / gift invites through `loan_accepted`.)
create function private.notify_invite_accepted() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.type = 'friend' and new.accepted_at is not null and old.accepted_at is null then
    perform private.notify_user(new.created_by, 'invite_accepted', jsonb_build_object(
      'invite_id', new.id,
      'invite_type', new.type,
      'by_user_id', new.accepted_by,
      'by_name', private.profile_name(new.accepted_by)
    ));
  end if;
  return null;
end;
$$;

create trigger invites_notify_accepted after update of accepted_at on public.invites
  for each row execute function private.notify_invite_accepted();

-- Someone with an account joined a library as a member: the other members with an account.
create function private.notify_household_joined() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.user_id is null or new.role <> 'member' then
    return null;
  end if;
  insert into public.notifications (user_id, type, payload)
  select m.user_id, 'household_joined', jsonb_build_object(
    'household_id', new.household_id,
    'household_name', private.household_name(new.household_id),
    'member_id', new.id,
    'member_name', new.display_name
  )
  from public.household_members m
  where m.household_id = new.household_id and m.user_id is not null and m.user_id <> new.user_id;
  return null;
end;
$$;

create trigger household_members_notify_joined after insert on public.household_members
  for each row execute function private.notify_household_joined();

create function private.notify_loan_change() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text := case when tg_op = 'UPDATE' then old.status end;
begin
  if new.status is not distinct from v_old then
    return null;
  end if;

  if new.status = 'pending' and new.to_user_id is not null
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
    perform private.notify_user(new.created_by, 'loan_accepted', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'by_name', private.profile_name(new.to_user_id),
      'book_title', new.title_snapshot
    ));
  elsif v_old = 'pending' and new.status = 'declined' then
    perform private.notify_user(new.created_by, 'loan_declined', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'by_name', private.profile_name(new.to_user_id),
      'book_title', new.title_snapshot
    ));
  elsif v_old = 'active' and new.status = 'returned' then
    -- The side that did not mark it returned is told.
    perform private.notify_user(
      case when new.ended_by is not distinct from new.to_user_id then new.created_by
        else new.to_user_id end,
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

create trigger loans_notify_change after insert or update of status on public.loans
  for each row execute function private.notify_loan_change();

-- ---------------------------------------------------------------------------------------------
-- Daily return reminders
-- ---------------------------------------------------------------------------------------------

-- Active loans due tomorrow, or overdue (the day after the due date, then weekly), once a day.
-- To the borrower; to the lender for a loan to someone without the app (overdue only).
create function private.queue_return_reminders() returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_loan public.loans;
  v_kind text;
begin
  for v_loan in
    select l.* from public.loans l
    where l.status = 'active'
      and l.due_date is not null
      and l.last_reminder_on is distinct from current_date
      and (
        (l.due_date = current_date + 1 and l.to_user_id is not null)
        or (l.due_date < current_date and (current_date - l.due_date - 1) % 7 = 0)
      )
    for update skip locked
  loop
    v_kind := case when v_loan.due_date = current_date + 1 then 'due_tomorrow' else 'overdue' end;
    perform private.notify_user(
      coalesce(v_loan.to_user_id, v_loan.created_by),
      'return_reminder',
      jsonb_build_object(
        'loan_id', v_loan.id,
        'kind', v_kind,
        'due_date', v_loan.due_date,
        'book_title', v_loan.title_snapshot,
        'lender_name', private.profile_name(v_loan.created_by),
        'borrower_name', coalesce(v_loan.to_name, private.profile_name(v_loan.to_user_id)),
        'to_lender', v_loan.to_user_id is null
      )
    );
    update public.loans l set last_reminder_on = current_date where l.id = v_loan.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Waking the `notify` function
-- ---------------------------------------------------------------------------------------------

-- URL: Vault `notify_url`, else `library_sync_url` with `sync-library` replaced by `notify`.
-- Secret: Vault `library_sync_secret` (header x-sync-secret). Never raises.
create function private.request_notify() returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'notify_url';
  if v_url is null then
    select regexp_replace(s.decrypted_secret, '/sync-library/?$', '/notify') into v_url
    from vault.decrypted_secrets s where s.name = 'library_sync_url';
  end if;
  select s.decrypted_secret into v_secret
  from vault.decrypted_secrets s where s.name = 'library_sync_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('source', 'trigger'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', v_secret),
    timeout_milliseconds := 30000
  );
exception when others then
  raise warning 'request_notify: %', sqlerrm;
end;
$$;

create function private.wake_notify() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_setting('exlibris.notify_woken', true) = txid_current()::text then
    return null;
  end if;
  perform set_config('exlibris.notify_woken', txid_current()::text, true);
  perform private.request_notify();
  return null;
end;
$$;

create trigger notifications_wake after insert on public.notifications
  for each statement execute function private.wake_notify();

-- pg_cron, every minute: pushes left pending (Expo unreachable, function down) are retried.
create function private.wake_notify_if_pending() returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.notifications n
    where n.push_status = 'pending'
      and (n.push_claimed_until is null or n.push_claimed_until <= now())
  ) then
    perform private.request_notify();
    return true;
  end if;
  return false;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Service RPCs for the `notify` function
-- ---------------------------------------------------------------------------------------------

-- Claims up to p_limit pending notifications (lease of 2 minutes) with their recipient's tokens.
-- Notifications of a user without device are marked `skipped` right away.
create function public.notify_claim(p_limit integer default 100)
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

  return query
  with claimed as (
    update public.notifications n
    set push_claimed_until = now() + interval '2 minutes', push_attempts = n.push_attempts + 1
    where n.id in (
      select c.id from public.notifications c
      where c.push_status = 'pending'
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

-- Results of a push batch: `p_sent` / `p_failed` are notification ids; `p_retry` go back to
-- pending (or failed after 5 attempts); `p_invalid_tokens` are deleted.
create function public.notify_ack(
  p_sent uuid[] default '{}',
  p_failed uuid[] default '{}',
  p_retry uuid[] default '{}',
  p_invalid_tokens text[] default '{}'
) returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notifications n
  set push_status = 'sent', pushed_at = now(), push_claimed_until = null
  where n.id = any(coalesce(p_sent, '{}'));
  update public.notifications n
  set push_status = 'failed', push_claimed_until = null
  where n.id = any(coalesce(p_failed, '{}'));
  update public.notifications n
  set push_status = case when n.push_attempts >= 5 then 'failed' else 'pending' end,
      push_claimed_until = null
  where n.id = any(coalesce(p_retry, '{}'));
  delete from public.push_tokens t where t.token = any(coalesce(p_invalid_tokens, '{}'));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Realtime, privileges, jobs
-- ---------------------------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
    )
  then
    alter publication supabase_realtime add table public.notifications;
  end if;
end;
$$;

revoke all on function
  public.register_push_token(text, text),
  public.unregister_push_token(text),
  public.mark_notifications_read(uuid[]),
  public.notify_claim(integer),
  public.notify_ack(uuid[], uuid[], uuid[], text[])
from public, anon;

revoke all on function
  public.notify_claim(integer),
  public.notify_ack(uuid[], uuid[], uuid[], text[])
from authenticated;

grant execute on function
  public.register_push_token(text, text),
  public.unregister_push_token(text),
  public.mark_notifications_read(uuid[])
to authenticated, service_role;

grant execute on function
  public.notify_claim(integer),
  public.notify_ack(uuid[], uuid[], uuid[], text[])
to service_role;

revoke all on function
  private.notify_user(uuid, text, jsonb),
  private.notify_invite_accepted(),
  private.notify_household_joined(),
  private.notify_loan_change(),
  private.queue_return_reminders(),
  private.request_notify(),
  private.wake_notify(),
  private.wake_notify_if_pending()
from public;

do $do$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron is not available: no push retry and no return reminders';
    return;
  end if;
  begin
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule(
      'exlibris_notify_retry',
      '* * * * *',
      'select private.wake_notify_if_pending()'
    );
    -- 08:00 UTC (09:00 / 10:00 in France).
    perform cron.schedule(
      'exlibris_return_reminders',
      '0 8 * * *',
      'select private.queue_return_reminders()'
    );
  exception when others then
    raise warning 'notification jobs not scheduled: %', sqlerrm;
  end;
end
$do$;

notify pgrst, 'reload schema';
