-- Phase 3: loans and gifts (state machine, borrower visibility, gift transfer), provenance,
-- library document, reading statistics, notifications and push tokens.
--   Léa (library L, the lender), Fred (library F, her friend), Sam (library S, no friend).
begin;
create extension if not exists pgtap with schema extensions;
select plan(89);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

create function pg_temp.logout() returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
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
  ('d0000000-0000-4000-8000-00000000000e', 'lea-p3@example.com', '{"display_name": "Léa"}', 'authenticated', 'authenticated'),
  ('d0000000-0000-4000-8000-00000000000f', 'fred-p3@example.com', '{"display_name": "Fred"}', 'authenticated', 'authenticated'),
  ('d0000000-0000-4000-8000-000000000005', 'sam-p3@example.com', '{"display_name": "Sam"}', 'authenticated', 'authenticated');
select set_config('test.hh_l', (select active_household_id::text from public.profiles where id = 'd0000000-0000-4000-8000-00000000000e'), true);
select set_config('test.hh_f', (select active_household_id::text from public.profiles where id = 'd0000000-0000-4000-8000-00000000000f'), true);
select set_config('test.hh_s', (select active_household_id::text from public.profiles where id = 'd0000000-0000-4000-8000-000000000005'), true);
select set_config('test.me_l', (select id::text from public.household_members where user_id = 'd0000000-0000-4000-8000-00000000000e'), true);
select set_config('test.me_f', (select id::text from public.household_members where user_id = 'd0000000-0000-4000-8000-00000000000f'), true);

-- Léa's books, a managed profile, reading statuses. Léa and Fred become friends.
select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select set_config('test.x', (select (public.add_copy(p_title => 'Germinal', p_authors => '{Émile Zola}', p_ol_work_id => 'OL118986W')).id::text), true);
select set_config('test.y', (select (public.add_copy(p_title => 'Nana', p_ol_work_id => 'OL118990W')).id::text), true);
select set_config('test.z', (select (public.add_copy(p_title => 'Carnet de famille')).id::text), true);
select public.add_copy(p_title => 'Germinal', p_ol_work_id => 'OL118986W', p_location => 'Grenier');
select set_config('test.kid', (select (public.create_managed_profile('Zoé')).id::text), true);
select public.set_read_status(current_setting('test.me_l')::uuid, 'ol:OL118986W', 'read');
select public.set_read_status(current_setting('test.me_l')::uuid, 'ol:OL118990W', 'reading');
select public.set_read_status(current_setting('test.kid')::uuid, 'ol:OL118990W', 'to_read');
select public.set_read_status(current_setting('test.me_l')::uuid, 'ol:OL000000W', 'read');

-- ---------------------------------------------------------------------------------------------
-- Reading statistics
-- ---------------------------------------------------------------------------------------------
create temporary table stats as select public.library_reading_stats() as j;
grant select on stats to authenticated;
select is((select (j->>'works_count')::int from stats), 3, 'three distinct works (two copies of Germinal)');
select is(
  (select jsonb_build_object('read', m->'read_count', 'reading', m->'reading_count', 'to_read', m->'to_read_count', 'pct', m->'read_percent')
   from stats, jsonb_array_elements(j->'members') m where m->>'display_name' = 'Léa'),
  '{"read": 1, "reading": 1, "to_read": 0, "pct": 33.3}'::jsonb,
  'Léa: one read (a work outside the library does not count), one reading, 33.3 %');
select is(
  (select m->>'to_read_count' from stats, jsonb_array_elements(j->'members') m where m->>'display_name' = 'Zoé'),
  '1', 'managed profiles are counted too');
select is((select j->'members'->0->>'role' from stats), 'owner', 'owner first');

select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select throws_ok(format('select public.library_reading_stats(%L)', current_setting('test.hh_l')), '42501', 'not_a_household_member', 'members only');
create temporary table finv as select public.create_friend_invite() as j;
grant select on finv to authenticated;
select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select public.accept_invite((select j->>'code' from finv));

-- ---------------------------------------------------------------------------------------------
-- Loan to a friend: pending → active → returned
-- ---------------------------------------------------------------------------------------------
select throws_ok(format('select public.lend_copy(%L, ''loan'', %L)', current_setting('test.x'), 'd0000000-0000-4000-8000-000000000005'), '22023', 'not_a_friend', 'one lends only to a friend');
select throws_ok(format('select public.lend_copy(%L, ''swap'')', current_setting('test.x')), '22023', 'invalid_loan_type', 'loan or gift');
select throws_ok(format('select public.lend_copy(%L, ''loan'', p_to_name => ''Paul'', p_due_date => current_date - 1)', current_setting('test.x')), '22023', 'invalid_due_date', 'no due date in the past');
create temporary table loan1 as select public.lend_copy(current_setting('test.x')::uuid, 'loan', 'd0000000-0000-4000-8000-00000000000f', p_due_date => current_date + 1, p_note => 'Prends-en soin') as j;
grant select on loan1 to authenticated;
select set_config('test.loan1', (select j->'loan'->>'id' from loan1), true);
select is((select j->'loan'->>'status' from loan1), 'pending', 'a loan to a friend waits for an answer');
select is((select j->'invite' from loan1), 'null'::jsonb, 'without invite');
select is((select j->'loan'->>'borrower_name' from loan1), 'Fred', 'to Fred');
select is((select status from public.copies where id = current_setting('test.x')::uuid), 'home', 'the copy is still home');
select throws_ok(format('select public.lend_copy(%L, ''gift'', p_to_name => ''Paul'')', current_setting('test.x')), 'PT409', 'copy_not_available', 'one open loan per copy');
select throws_ok(format('update public.copies set status = ''lent_out'' where id = %L', current_setting('test.y')), '42501', null, 'the copy status is not client-writable');

select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select is((select count(*) from public.copies where id = current_setting('test.x')::uuid), 0::bigint, 'Fred does not see the copy before accepting');
select is((select count(*) from public.loans), 1::bigint, 'but reads the loan offered to him');
select is((select jsonb_array_length(public.my_loans()->'borrowed')), 1, 'my_loans lists the offer as borrowed');
select is((select public.respond_to_loan(current_setting('test.loan1')::uuid, true)->>'status'), 'active', 'Fred accepts: the loan is active');
select is((select to_household_id::text from public.loans where id = current_setting('test.loan1')::uuid), current_setting('test.hh_f'), 'into his active library');
select is((select public.borrowed_copy(current_setting('test.x')::uuid)->>'title'), 'Germinal', 'he reads the borrowed copy (borrowed_copy)');
select is((select count(*) from public.copies where household_id = current_setting('test.hh_l')::uuid), 0::bigint, 'and no row of Léa''s library');
select is((select count(*) from public.household_members where household_id = current_setting('test.hh_l')::uuid), 0::bigint, 'nor its members');
update public.copies set location = 'Chez Fred' where id = current_setting('test.x')::uuid;
select is((select location from public.copies where id = current_setting('test.x')::uuid), null, 'he cannot change it');
select is((select public.respond_to_loan(current_setting('test.loan1')::uuid, true)->>'status'), 'active', 'accepting again is harmless');
select is((select jsonb_array_length(public.copy_provenance(current_setting('test.x')::uuid))), 2, 'the borrower reads its provenance');

select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select is((select status from public.copies where id = current_setting('test.x')::uuid), 'lent_out', 'the copy is lent out, still in Léa''s library');
select is(
  (select jsonb_build_object('borrower', l->'borrower_name', 'direction', l->'direction', 'overdue', l->'overdue', 'library', l->'to_household_name')
   from jsonb_array_elements(public.my_loans()->'lent') l),
  '{"borrower": "Fred", "direction": "lent", "overdue": false, "library": "Bibliothèque de Fred"}'::jsonb,
  'Léa sees it in her lent books');
select is(
  (select borrower_name from public.copy_borrowers(array[current_setting('test.x')::uuid])),
  'Fred', 'copy_borrowers gives the borrower of her copy');
select public.create_household('Maison de campagne');
select throws_ok(
  format('select public.move_copy(%L, (select id from public.households where name = ''Maison de campagne''))', current_setting('test.x')),
  'PT409', 'copy_not_available', 'a lent copy does not change library');
select throws_ok(format('select public.cancel_loan(%L)', current_setting('test.loan1')), 'PT409', 'invalid_loan_state', 'an active loan cannot be cancelled');

select pg_temp.logout();
select is(
  (select jsonb_build_object('bh', private.library_borrower_document(current_setting('test.x')::uuid)->'borrower_household_id', 'bn', d->'borrower_name', 'ls', d->'loan_status', 'ln', d->'lender_name', 'lib', d->'owner_library_name', 'due', d->'loan_due_date', 'started', (d->>'loan_started_at') is not null)
   from (select private.library_document(current_setting('test.x')::uuid) as d) x),
  jsonb_build_object('bh', current_setting('test.hh_f'), 'bn', 'Fred', 'ls', 'active', 'ln', 'Léa', 'lib', 'Bibliothèque de Léa', 'due', (current_date + 1)::text, 'started', true),
  'the library document carries the loan');
select is(
  (select array_agg(distinct household_id::text order by household_id::text) from private.library_outbox where copy_id = current_setting('test.x')::uuid),
  (select array_agg(h order by h) from unnest(array[current_setting('test.hh_l'), current_setting('test.hh_f')]) h),
  'the loan queues the copy for both libraries');
select is(
  (select payload->>'from_name' || ' ' || (payload->>'book_title') from public.notifications where user_id = 'd0000000-0000-4000-8000-00000000000f' and type = 'loan_received'),
  'Léa Germinal', 'Fred was told of the offer');
select is(
  (select count(*) from public.notifications where user_id = 'd0000000-0000-4000-8000-00000000000e' and type = 'loan_accepted'),
  1::bigint, 'Léa is told he accepted');

-- Return reminders: due tomorrow, once a day.
select is(private.queue_return_reminders(), 1, 'a reminder for the loan due tomorrow');
select is(private.queue_return_reminders(), 0, 'only once a day');
select is(
  (select payload->>'kind' || ' ' || (payload->>'to_lender') from public.notifications where user_id = 'd0000000-0000-4000-8000-00000000000f' and type = 'return_reminder'),
  'due_tomorrow false', 'to the borrower');

select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select is((select public.return_loan(current_setting('test.loan1')::uuid)->>'status'), 'returned', 'the borrower marks it returned');
select is((select count(*) from public.copies where id = current_setting('test.x')::uuid), 0::bigint, 'and no longer sees the copy');
select is((select public.return_loan(current_setting('test.loan1')::uuid)->>'status'), 'returned', 'returning again is harmless');
select throws_ok(format('select public.copy_provenance(%L)', current_setting('test.x')), 'PT404', 'copy_not_found', 'nor its provenance');
select pg_temp.logout();
select is((select status from public.copies where id = current_setting('test.x')::uuid), 'home', 'the copy is home again');
select is((select count(*) from public.notifications where user_id = 'd0000000-0000-4000-8000-00000000000e' and type = 'loan_returned' and payload->>'by_name' = 'Fred'), 1::bigint, 'Léa is told it was returned');

-- ---------------------------------------------------------------------------------------------
-- Declined, cancelled, to a name
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select set_config('test.loan2', (select public.lend_copy(current_setting('test.x')::uuid, 'gift', 'd0000000-0000-4000-8000-00000000000f')->'loan'->>'id'), true);
select set_config('test.loan3', (select public.lend_copy(current_setting('test.y')::uuid, 'loan', 'd0000000-0000-4000-8000-00000000000f')->'loan'->>'id'), true);
select is((select public.cancel_loan(current_setting('test.loan3')::uuid)->>'status'), 'cancelled', 'the lender cancels a pending offer');
select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select throws_ok(format('select public.respond_to_loan(%L, true)', current_setting('test.loan3')), 'PT409', 'invalid_loan_state', 'a cancelled offer cannot be accepted');
select is((select public.respond_to_loan(current_setting('test.loan2')::uuid, false)->>'status'), 'declined', 'the recipient declines a gift');
select throws_ok(format('select public.return_loan(%L)', current_setting('test.loan2')), 'PT409', 'invalid_loan_state', 'nothing to return');
select pg_temp.logout();
select is((select count(*) from public.notifications where user_id = 'd0000000-0000-4000-8000-00000000000e' and type = 'loan_declined'), 1::bigint, 'Léa is told it was declined');

select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select set_config('test.loan4', (select public.lend_copy(current_setting('test.y')::uuid, 'loan', p_to_name => 'Paul')->'loan'->>'id'), true);
select is((select status from public.loans where id = current_setting('test.loan4')::uuid), 'active', 'a loan to a name is active at once');
select is((select status from public.copies where id = current_setting('test.y')::uuid), 'lent_out', 'the copy is lent out');
select pg_temp.logout();
update public.loans set due_date = current_date - 1 where id = current_setting('test.loan4')::uuid;
select is(private.queue_return_reminders(), 1, 'overdue the day after its due date');
select is(
  (select payload->>'kind' || ' ' || (payload->>'borrower_name') from public.notifications where user_id = 'd0000000-0000-4000-8000-00000000000e' and type = 'return_reminder'),
  'overdue Paul', 'the lender is reminded for someone without the app');
select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select is((select (l->>'overdue')::boolean from jsonb_array_elements(public.my_loans()->'lent') l where l->>'id' = current_setting('test.loan4')), true, 'and the loan is overdue');
select public.return_loan(current_setting('test.loan4')::uuid);
select set_config('test.loan5', (select public.lend_copy(current_setting('test.y')::uuid, 'gift', p_to_name => 'Paul')->'loan'->>'id'), true);
select is((select status from public.loans where id = current_setting('test.loan5')::uuid), 'completed', 'a gift to a name is completed at once');
select is((select status from public.copies where id = current_setting('test.y')::uuid), 'given_away', 'the copy is kept as given away');
select is((select (public.library_reading_stats()->>'works_count')::int), 2, 'and leaves the statistics');
select throws_ok(format('select public.lend_copy(%L)', current_setting('test.y')), 'PT409', 'copy_not_available', 'a given copy cannot be lent');

-- ---------------------------------------------------------------------------------------------
-- Loan by invite (Sam, not a friend yet)
-- ---------------------------------------------------------------------------------------------
create temporary table linv as select public.lend_copy(current_setting('test.x')::uuid, 'loan', p_due_date => current_date + 30) as j;
grant select on linv to authenticated;
select is((select j->'invite'->>'type' || ' ' || (j->'loan'->>'status') from linv), 'loan pending', 'a loan without recipient comes with a loan invite');
select is((select j->'loan'->'invite'->>'id' from linv), (select j->'invite'->>'id' from linv), 'which the lender finds on the loan');
select pg_temp.login('d0000000-0000-4000-8000-000000000005');
select is((select jsonb_array_length(public.my_loans()->'borrowed')), 0, 'Sam sees no loan before accepting');
select is(
  (select p->'loan'->'book'->>'title' || ' / ' || (p->'household'->>'name') from (select public.preview_invite(j->'invite'->>'code') as p from linv) x),
  'Germinal / Bibliothèque de Léa', 'the preview shows the book and the lender''s library');
select is((select public.accept_invite(j->'invite'->>'token')->>'household_id' from linv), current_setting('test.hh_s'), 'Sam accepts it into his library');
select is((select status || ' ' || to_user_id from public.loans where id = (select (j->'loan'->>'id')::uuid from linv)), 'active d0000000-0000-4000-8000-000000000005', 'the loan is his and active');
select is((select public.my_friends()->0->>'display_name'), 'Léa', 'and Léa is his friend');
select is((select count(*) from public.copies), 0::bigint, 'he reads no copy row of Léa''s');
select public.return_loan((select (j->'loan'->>'id')::uuid from linv));

-- ---------------------------------------------------------------------------------------------
-- Gifts with the app: the copy moves
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select set_config('test.loan6', (select public.lend_copy(current_setting('test.x')::uuid, 'gift', 'd0000000-0000-4000-8000-00000000000f')->'loan'->>'id'), true);
create temporary table ginv as select public.lend_copy(current_setting('test.z')::uuid, 'gift') as j;
grant select on ginv to authenticated;
select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select public.set_read_status(current_setting('test.me_f')::uuid, 'ol:OL118986W', 'to_read');
select is((select public.respond_to_loan(current_setting('test.loan6')::uuid, true)->>'status'), 'completed', 'Fred accepts the gift');
select is(
  (select household_id::text || ' ' || status from public.copies where id = current_setting('test.x')::uuid),
  current_setting('test.hh_f') || ' home', 'the copy moved to his library, home');
update public.copies set location = 'Bureau' where id = current_setting('test.x')::uuid;
select is((select location from public.copies where id = current_setting('test.x')::uuid), 'Bureau', 'it is his to edit');
select is((select status from public.reads where member_id = current_setting('test.me_f')::uuid and work_key = 'ol:OL118986W'), 'to_read', 'his reading status is untouched');
select is(
  (select string_agg(e->>'type', ',') from jsonb_array_elements(public.copy_provenance(current_setting('test.x')::uuid)) e),
  'added,lent,returned,lent,returned,given,received', 'the provenance keeps its whole history');
select is(
  (select e->'from'->>'person_name' || ' → ' || (e->'to'->>'household_name') from jsonb_array_elements(public.copy_provenance(current_setting('test.x')::uuid)) e where e->>'type' = 'received'),
  'Léa → Bibliothèque de Fred', 'with names');
select is((select public.accept_invite(j->'invite'->>'code')->>'type' from ginv), 'gift', 'he accepts the gift invite of a custom book');
select is(
  (select b.household_id::text from public.copies c join public.custom_books b on b.id = c.custom_book_id where c.id = current_setting('test.z')::uuid),
  current_setting('test.hh_f'), 'its custom book is copied into his library');
select pg_temp.login('d0000000-0000-4000-8000-00000000000e');
select is((select count(*) from public.copies where id = current_setting('test.x')::uuid), 0::bigint, 'Léa no longer sees the given copy');
select is((select count(*) from public.reads where member_id = current_setting('test.me_l')::uuid and work_key = 'ol:OL118986W'), 1::bigint, 'but keeps her reading status');
select is((select jsonb_array_length(public.my_loans()->'history')), 8, 'and her history');

-- Storage: the recipient of a gift reads the visuals of its custom book in the giver's folder.
select pg_temp.logout();
update public.custom_books set spine_crop_path = current_setting('test.hh_l') || '/spines/z.jpg'
where id = (select custom_book_id from public.copies where id = current_setting('test.z')::uuid);
select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select ok(private.can_read_copy_visual(current_setting('test.hh_l') || '/spines/z.jpg'), 'the gift recipient reads the spine crop of the given book');
select ok(not private.can_read_copy_visual(current_setting('test.hh_l') || '/spines/other.jpg'), 'and nothing else of the giver''s folder');
select pg_temp.login('d0000000-0000-4000-8000-000000000005');
select ok(not private.can_read_copy_visual(current_setting('test.hh_l') || '/spines/z.jpg'), 'others do not');

-- ---------------------------------------------------------------------------------------------
-- Notifications and push tokens
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select throws_ok('select public.register_push_token(''not-a-token'')', '22023', 'invalid_push_token', 'push tokens are Expo tokens');
select public.register_push_token('ExponentPushToken[fred-device]', 'ios');
select is((select count(*) from public.notifications where user_id <> 'd0000000-0000-4000-8000-00000000000f'), 0::bigint, 'one reads only one''s notifications');
select throws_ok('update public.notifications set type = ''loan_returned''', '42501', null, 'only read_at is writable');
select ok(public.mark_notifications_read() > 0, 'mark_notifications_read marks them read');
select is((select count(*) from public.notifications where read_at is null), 0::bigint, 'all of them');

select pg_temp.as_service();
create temporary table claimed as select * from public.notify_claim(500);
select ok((select bool_and(tokens = array['ExponentPushToken[fred-device]']) from claimed), 'notify_claim returns pending notifications with their tokens');
select is((select count(*) from public.notifications where push_status = 'skipped' and user_id = 'd0000000-0000-4000-8000-00000000000e'), (select count(*) from public.notifications where user_id = 'd0000000-0000-4000-8000-00000000000e'), 'users without device are skipped');
select public.notify_ack(p_sent => (select array_agg(id) from claimed), p_invalid_tokens => array['ExponentPushToken[fred-device]']);
select is((select count(*) from public.notifications where push_status = 'sent'), (select count(*) from claimed), 'sent ones are marked');
select is((select count(*) from public.push_tokens), 0::bigint, 'and invalid tokens dropped');
select pg_temp.login('d0000000-0000-4000-8000-00000000000f');
select throws_ok('select public.notify_claim()', '42501', null, 'notify_claim is service only');

select * from finish();
rollback;
