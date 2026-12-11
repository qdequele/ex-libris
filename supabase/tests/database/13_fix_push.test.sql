-- Phase 3 security review, push pipeline and reminders: 10 tokens per user, attempts counted at
-- claim time, release without spending an attempt, reminders after a missed day, lender side
-- reminded of an overdue loan, no library sync for `last_reminder_on`.
--   Lia (library L) lends to Tom (library T).
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

create function pg_temp.as_service() returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  set local role service_role;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('e4000000-0000-4000-8000-00000000000a', 'lia-fix@example.com', '{"display_name": "Lia"}', 'authenticated', 'authenticated'),
  ('e4000000-0000-4000-8000-00000000000b', 'tom-fix@example.com', '{"display_name": "Tom"}', 'authenticated', 'authenticated');

-- ---------------------------------------------------------------------------------------------
-- 10 tokens per user
-- ---------------------------------------------------------------------------------------------
insert into public.push_tokens (token, user_id, platform, created_at, updated_at)
select format('ExponentPushToken[lia-%s]', i), 'e4000000-0000-4000-8000-00000000000a', 'ios',
  now() - make_interval(mins => i), now() - make_interval(mins => i)
from generate_series(1, 11) i;
select pg_temp.login('e4000000-0000-4000-8000-00000000000a');
select public.register_push_token('ExponentPushToken[lia-new]', 'ios');
reset role;
select is((select count(*) from public.push_tokens where user_id = 'e4000000-0000-4000-8000-00000000000a'), 10::bigint, 'at most 10 tokens per user');
select is(
  (select array_agg(token order by token) from public.push_tokens where user_id = 'e4000000-0000-4000-8000-00000000000a' and token in ('ExponentPushToken[lia-10]', 'ExponentPushToken[lia-11]', 'ExponentPushToken[lia-new]')),
  array['ExponentPushToken[lia-new]'], 'the oldest ones are evicted');
select pg_temp.login('e4000000-0000-4000-8000-00000000000b');
select public.register_push_token('ExponentPushToken[lia-1]', 'android');
reset role;
select is((select user_id::text from public.push_tokens where token = 'ExponentPushToken[lia-1]'), 'e4000000-0000-4000-8000-00000000000b', 'a token registered again moves to the new account');

-- ---------------------------------------------------------------------------------------------
-- Attempts counted at claim time
-- ---------------------------------------------------------------------------------------------
-- Only this test's notifications are pending (others of the shared database are set aside).
create temporary table set_aside as
  select id from public.notifications where push_status = 'pending';
update public.notifications set push_status = 'skipped' where id in (select id from set_aside);
insert into public.notifications (id, user_id, type, payload, push_attempts, push_claimed_until) values
  ('e4100000-0000-4000-8000-000000000001', 'e4000000-0000-4000-8000-00000000000a', 'invite_accepted', '{}', 4, null),
  ('e4100000-0000-4000-8000-000000000002', 'e4000000-0000-4000-8000-00000000000a', 'invite_accepted', '{}', 5, now() - interval '1 minute'),
  ('e4100000-0000-4000-8000-000000000003', 'e4000000-0000-4000-8000-00000000000a', 'invite_accepted', '{}', 0, null);
select pg_temp.as_service();
create temporary table claim1 as select * from public.notify_claim(100);
select is((select array_agg(id::text order by id) from claim1), array['e4100000-0000-4000-8000-000000000001', 'e4100000-0000-4000-8000-000000000003'],
  'a notification claimed 5 times without an answer is not claimed again');
select is((select push_status from public.notifications where id = 'e4100000-0000-4000-8000-000000000002'), 'failed', 'it is marked failed');
select is((select attempts from claim1 where id = 'e4100000-0000-4000-8000-000000000001'), 5, 'the claim counts an attempt');
-- The worker died: the lease expires.
reset role;
update public.notifications set push_claimed_until = now() - interval '1 second' where id in (select id from claim1);
select pg_temp.as_service();
create temporary table claim2 as select * from public.notify_claim(100);
select is((select array_agg(id::text) from claim2), array['e4100000-0000-4000-8000-000000000003'], 'after the 5th unanswered claim it is given up');
select is((select push_status from public.notifications where id = 'e4100000-0000-4000-8000-000000000001'), 'failed', 'and marked failed');
select public.notify_ack(p_release => array['e4100000-0000-4000-8000-000000000003'::uuid]);
select is((select push_attempts || ' ' || push_status || ' ' || (push_claimed_until is null)::text from public.notifications where id = 'e4100000-0000-4000-8000-000000000003'),
  '1 pending true', 'a released notification gets its attempt back and is claimable at once');
reset role;
update public.notifications set push_status = 'pending' where id in (select id from set_aside);

-- ---------------------------------------------------------------------------------------------
-- Reminders
-- ---------------------------------------------------------------------------------------------
insert into public.friendships (user_a, user_b, status) values ('e4000000-0000-4000-8000-00000000000a', 'e4000000-0000-4000-8000-00000000000b', 'accepted');
select pg_temp.login('e4000000-0000-4000-8000-00000000000a');
select set_config('test.copy', (select (public.add_copy(p_title => 'Le Rouge et le Noir')).id::text), true);
select set_config('test.loan', (select public.lend_copy(current_setting('test.copy')::uuid, 'loan', 'e4000000-0000-4000-8000-00000000000b')->'loan'->>'id'), true);
select pg_temp.login('e4000000-0000-4000-8000-00000000000b');
select public.respond_to_loan(current_setting('test.loan')::uuid, true);
reset role;
-- Overdue for 3 days (the job did not run on the day after the due date).
update public.loans set due_date = current_date - 3 where id = current_setting('test.loan')::uuid;
delete from private.library_outbox where copy_id = current_setting('test.copy')::uuid;
-- Only this loan is considered.
create temporary table other_loans as
  select id, last_reminder_on from public.loans where status = 'active' and due_date is not null and id <> current_setting('test.loan')::uuid;
update public.loans set last_reminder_on = current_date where id in (select id from other_loans);
select is(private.queue_return_reminders(), 1, 'an overdue loan is reminded even if the job missed a day');
select is(
  (select array_agg(user_id::text || ' ' || (payload->>'to_lender') order by user_id) from public.notifications where type = 'return_reminder' and payload->>'loan_id' = current_setting('test.loan')),
  array['e4000000-0000-4000-8000-00000000000a true', 'e4000000-0000-4000-8000-00000000000b false'],
  'the borrower and the lender are reminded');
select is(private.queue_return_reminders(), 0, 'once a day');
select is((select count(*) from private.library_outbox where copy_id = current_setting('test.copy')::uuid), 0::bigint,
  'recording the reminder does not queue a library sync');
update public.loans set last_reminder_on = current_date - 7 where id = current_setting('test.loan')::uuid;
select is(private.queue_return_reminders(), 1, 'reminded again a week later');
update public.loans l set last_reminder_on = o.last_reminder_on from other_loans o where l.id = o.id;

select * from finish();
rollback;
