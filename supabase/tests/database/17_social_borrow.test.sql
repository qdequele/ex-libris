-- Phase 4: "Qui parmi mes amis a ce livre ?" and the borrow request flow.
--   Library L: Léa (owner), Marc (member). Fred: Léa's friend (library F). Sam: Marc's friend.
--   Nora: nobody's friend.
begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('f3000000-0000-4000-8000-00000000000a', 'lea-b@example.com', '{"display_name": "Léa"}', 'authenticated', 'authenticated'),
  ('f3000000-0000-4000-8000-00000000000b', 'marc-b@example.com', '{"display_name": "Marc"}', 'authenticated', 'authenticated'),
  ('f3000000-0000-4000-8000-00000000000f', 'fred-b@example.com', '{"display_name": "Fred"}', 'authenticated', 'authenticated'),
  ('f3000000-0000-4000-8000-00000000000c', 'sam-b@example.com', '{"display_name": "Sam"}', 'authenticated', 'authenticated'),
  ('f3000000-0000-4000-8000-00000000000e', 'nora-b@example.com', '{"display_name": "Nora"}', 'authenticated', 'authenticated');
select set_config('test.hh_l', (select active_household_id::text from public.profiles where id = 'f3000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_f', (select active_household_id::text from public.profiles where id = 'f3000000-0000-4000-8000-00000000000f'), true);
insert into public.household_members (household_id, user_id, display_name) values
  (current_setting('test.hh_l')::uuid, 'f3000000-0000-4000-8000-00000000000b', 'Marc');
insert into public.friendships (user_a, user_b, status) values
  ('f3000000-0000-4000-8000-00000000000a', 'f3000000-0000-4000-8000-00000000000f', 'accepted'),
  ('f3000000-0000-4000-8000-00000000000c', 'f3000000-0000-4000-8000-00000000000b', 'accepted');

select pg_temp.login('f3000000-0000-4000-8000-00000000000a');
select public.add_copy(p_title => 'Germinal', p_ol_work_id => 'OL910001W', p_location => 'Salon');
select public.add_copy(p_title => 'Germinal', p_ol_work_id => 'OL910001W', p_location => 'Cave');
select public.add_copy(p_title => 'Nana', p_ol_work_id => 'OL910002W');
select set_config('test.g_lent', (select id::text from public.copies where location = 'Cave' and household_id = current_setting('test.hh_l')::uuid), true);
select set_config('test.g_home', (select id::text from public.copies where location = 'Salon' and household_id = current_setting('test.hh_l')::uuid), true);
select set_config('test.nana', (select id::text from public.copies where title_snapshot = 'Nana' and household_id = current_setting('test.hh_l')::uuid), true);
select public.lend_copy(current_setting('test.g_lent')::uuid, 'loan', p_to_name => 'Paulette');

-- ---------------------------------------------------------------------------------------------
-- Who has this book
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('f3000000-0000-4000-8000-00000000000f');
create temporary table fw as select public.friends_with_work('ol:OL910001W') as j;
select is((select jsonb_array_length(j) from fw), 2, 'Fred sees both copies of his friend''s library');
select is((select jsonb_agg(jsonb_build_array(r->>'availability', r->>'can_request') order by r->>'availability') from fw, jsonb_array_elements(j) r),
  '[["available", "true"], ["lent", "false"]]'::jsonb, 'availability, and whether he can ask');
select is((select j->0->'friends' from fw), '[{"user_id": "f3000000-0000-4000-8000-00000000000a", "display_name": "Léa"}]'::jsonb, 'through Léa (not Marc)');
select is((select j->0->>'library_name' from fw), 'Bibliothèque de Léa', 'the library name');
select ok((select j::text !~ '(Salon|Cave|Paulette)' from fw), 'no location, no borrower');
select pg_temp.login('f3000000-0000-4000-8000-00000000000e');
select is((select jsonb_array_length(public.friends_with_work('ol:OL910001W'))), 0, 'Nora sees nothing');
select pg_temp.login('f3000000-0000-4000-8000-00000000000b');
select is((select jsonb_array_length(public.friends_with_work('ol:OL910001W'))), 0, 'members do not see their own library there');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.g_home')), '22023', 'own_copy', 'nor ask for their own copy');

-- ---------------------------------------------------------------------------------------------
-- Request, accept
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('f3000000-0000-4000-8000-00000000000e');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.g_home')), 'PT404', 'copy_not_found', 'a non-friend cannot ask');
select pg_temp.login('f3000000-0000-4000-8000-00000000000f');
create temporary table req as
  select public.request_loan(p_household_id => current_setting('test.hh_l')::uuid, p_work_key => 'ol:OL910001W', p_note => 'Pour les vacances') as j;
grant select on req to authenticated;
select is((select jsonb_build_object('status', j->>'status', 'copy', j->>'copy_id', 'to', j->>'to_household_id', 'direction', j->>'direction', 'lender', j->>'lender_name') from req),
  jsonb_build_object('status', 'requested', 'copy', current_setting('test.g_home'), 'to', current_setting('test.hh_f'), 'direction', 'borrowed', 'lender', null),
  'Fred asks for the available copy, into his library');
select is((select r->'my_request'->>'status' from jsonb_array_elements(public.friends_with_work('ol:OL910001W')) r where r->>'copy_id' = current_setting('test.g_home')), 'requested', 'his request shows');
select is((select public.request_loan(p_household_id => current_setting('test.hh_l')::uuid, p_work_key => 'ol:OL910001W')->>'id'), (select j->>'id' from req), 'asking again returns the same request');
select is((select jsonb_array_length(public.my_loans()->'borrowed')), 1, 'in his borrowed list');
select throws_ok(format('select public.respond_to_loan_request(%L, true)', (select j->>'id' from req)), 'PT404', 'loan_not_found', 'he cannot accept it himself');

select pg_temp.login('f3000000-0000-4000-8000-00000000000a');
select is((select payload->>'by_name' from public.notifications where type = 'loan_requested'), 'Fred', 'Léa is notified');
select is((select jsonb_array_length(public.my_loans()->'lent')), 2, 'the request is in the library''s list');
reset role;
select ok(not private.copy_has_open_loan(current_setting('test.g_home')::uuid), 'a request does not block the copy');
select pg_temp.login('f3000000-0000-4000-8000-00000000000b');
select is((select count(*)::int from public.notifications where type = 'loan_requested'), 1, 'every account member is notified');
select throws_ok(format('select public.respond_to_loan_request(%L, true, %L)', (select j->>'id' from req), current_date - 1), '22023', 'invalid_due_date', 'due date not in the past');
select is((select jsonb_build_object('status', r->>'status', 'lender', r->>'lender_name', 'due', r->>'due_date') from (select public.respond_to_loan_request((select (j->>'id')::uuid from req), true, current_date + 14) as r) x),
  jsonb_build_object('status', 'active', 'lender', 'Marc', 'due', (current_date + 14)::text), 'Marc accepts: an active loan, Marc lends it');
select is((select public.respond_to_loan_request((select (j->>'id')::uuid from req), true)->>'status'), 'active', 'accepting again changes nothing');
select is((select status from public.copies where id = current_setting('test.g_home')::uuid), 'lent_out', 'the copy is lent out');
select is((select type || ' ' || to_person_name from public.copy_events where copy_id = current_setting('test.g_home')::uuid and type = 'lent'), 'lent Fred', 'provenance records it');
select pg_temp.login('f3000000-0000-4000-8000-00000000000f');
select is((select payload->>'by_name' from public.notifications where type = 'loan_accepted'), 'Marc', 'Fred is told who accepted');
select is((select public.borrowed_copy(current_setting('test.g_home')::uuid)->>'title'), 'Germinal', 'and reads the borrowed copy');

-- ---------------------------------------------------------------------------------------------
-- Decline, cancel
-- ---------------------------------------------------------------------------------------------
select set_config('test.r2', (select public.request_loan(current_setting('test.nana')::uuid)->>'id'), true);
select pg_temp.login('f3000000-0000-4000-8000-00000000000a');
select is((select public.respond_to_loan_request(current_setting('test.r2')::uuid, false)->>'status'), 'declined', 'Léa declines');
select pg_temp.login('f3000000-0000-4000-8000-00000000000f');
select is((select payload->>'by_name' from public.notifications where type = 'loan_declined'), 'Léa', 'Fred is told');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.nana')), 'PT429', 'request_cooldown', 'and cannot ask again for 7 days');
reset role;
delete from private.loan_request_declines where user_id = 'f3000000-0000-4000-8000-00000000000f';
select pg_temp.login('f3000000-0000-4000-8000-00000000000f');
select set_config('test.r3', (select public.request_loan(current_setting('test.nana')::uuid)->>'id'), true);
select is((select public.cancel_loan_request(current_setting('test.r3')::uuid)->>'status'), 'cancelled', 'Fred withdraws a request');
select is((select public.cancel_loan_request(current_setting('test.r3')::uuid)->>'status'), 'cancelled', 'twice is a no-op');
select pg_temp.login('f3000000-0000-4000-8000-00000000000a');
select throws_ok(format('select public.respond_to_loan_request(%L, true)', current_setting('test.r3')), 'PT409', 'invalid_loan_state', 'a withdrawn request cannot be accepted');

-- ---------------------------------------------------------------------------------------------
-- Unfriending, library made private
-- ---------------------------------------------------------------------------------------------
-- (The withdrawal above blocks asking for the book again for 24 hours.)
reset role;
update private.loan_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f3000000-0000-4000-8000-00000000000f');
select set_config('test.r4', (select public.request_loan(current_setting('test.nana')::uuid)->>'id'), true);
select pg_temp.login('f3000000-0000-4000-8000-00000000000a');
select public.remove_friend('f3000000-0000-4000-8000-00000000000f');
select is((select status from public.loans where id = current_setting('test.r4')::uuid), 'cancelled', 'unfriending cancels the pending request');
select is((select status from public.loans where copy_id = current_setting('test.g_home')::uuid and status = 'active'), 'active', 'the active loan survives');
select pg_temp.login('f3000000-0000-4000-8000-00000000000f');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.nana')), 'PT404', 'copy_not_found', 'no new request');
select is((select jsonb_array_length(public.my_loans()->'borrowed')), 1, 'Fred still has his borrowed book');

select pg_temp.login('f3000000-0000-4000-8000-00000000000c');
select set_config('test.r5', (select public.request_loan(current_setting('test.nana')::uuid)->>'id'), true);
select is((select status from public.loans where id = current_setting('test.r5')::uuid), 'requested', 'Sam, Marc''s friend, can ask');
select pg_temp.login('f3000000-0000-4000-8000-00000000000a');
select public.set_household_friends_visibility(current_setting('test.hh_l')::uuid, 'private');
select is((select status from public.loans where id = current_setting('test.r5')::uuid), 'cancelled', 'making the library private cancels its requests');

-- Throttle.
reset role;
update public.households set friends_visibility = 'friends' where id = current_setting('test.hh_l')::uuid;
insert into private.rate_events (user_id, action)
select 'f3000000-0000-4000-8000-00000000000c', 'loan_request' from generate_series(1, 19);
select pg_temp.login('f3000000-0000-4000-8000-00000000000c');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.nana')), 'PT429', 'too_many_attempts', '20 requests per day');

select * from finish();
rollback;
