-- Phase 4 security re-check fixes.
--   Library L: Léa (owner), Marc (member). Fred, Gaby, Hugo: Léa's friends. Library F: Fred
--   (owner), Flora (member). Library P (private): Paul (owner), Mia (member, Fred's friend).
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

-- A copy of Léa's library L (as a member of it), its id.
create function pg_temp.copy(p_title text, p_work text, p_cover text default null) returns uuid
language sql as $$
  select (public.add_copy(p_title => p_title, p_ol_work_id => p_work, p_cover_url => p_cover,
    p_household_id => current_setting('test.hh_l')::uuid)).id;
$$;
grant execute on function pg_temp.copy(text, text, text) to authenticated;

-- The cover of a loan in a list of my_loans, as the caller.
create function pg_temp.my_loan_cover(p_list text, p_loan_id text) returns text
language sql as $$
  select l->'book'->>'cover_url' from jsonb_array_elements(public.my_loans()->p_list) l
  where l->>'id' = p_loan_id;
$$;
grant execute on function pg_temp.my_loan_cover(text, text) to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('f6000000-0000-4000-8000-00000000000a', 'lea-r@example.com', '{"display_name": "Léa"}', 'authenticated', 'authenticated'),
  ('f6000000-0000-4000-8000-00000000000b', 'marc-r@example.com', '{"display_name": "Marc"}', 'authenticated', 'authenticated'),
  ('f6000000-0000-4000-8000-00000000000f', 'fred-r@example.com', '{"display_name": "Fred"}', 'authenticated', 'authenticated'),
  ('f6000000-0000-4000-8000-000000000001', 'flora-r@example.com', '{"display_name": "Flora"}', 'authenticated', 'authenticated'),
  ('f6000000-0000-4000-8000-000000000002', 'gaby-r@example.com', '{"display_name": "Gaby"}', 'authenticated', 'authenticated'),
  ('f6000000-0000-4000-8000-000000000003', 'hugo-r@example.com', '{"display_name": "Hugo"}', 'authenticated', 'authenticated');
select set_config('test.hh_l', (select active_household_id::text from public.profiles where id = 'f6000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_f', (select active_household_id::text from public.profiles where id = 'f6000000-0000-4000-8000-00000000000f'), true);
insert into public.household_members (household_id, user_id, display_name) values
  (current_setting('test.hh_l')::uuid, 'f6000000-0000-4000-8000-00000000000b', 'Marc'),
  (current_setting('test.hh_f')::uuid, 'f6000000-0000-4000-8000-000000000001', 'Flora');
insert into public.friendships (user_a, user_b, status) values
  ('f6000000-0000-4000-8000-00000000000a', 'f6000000-0000-4000-8000-00000000000f', 'accepted'),
  ('f6000000-0000-4000-8000-00000000000a', 'f6000000-0000-4000-8000-000000000002', 'accepted'),
  ('f6000000-0000-4000-8000-00000000000a', 'f6000000-0000-4000-8000-000000000003', 'accepted');

-- =============================================================================================
-- 1. Loans show the copy's own cover to the lending library and to the active borrower
-- =============================================================================================
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select set_config('test.cover', current_setting('test.hh_l') || '/covers/germinal.jpg', true);
select set_config('test.c1', pg_temp.copy('Germinal', 'OL940001W', current_setting('test.cover'))::text, true);
select pg_temp.login('f6000000-0000-4000-8000-000000000002');
select set_config('test.r1g', public.request_loan(current_setting('test.c1')::uuid)->>'id', true);
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
select set_config('test.r1f', public.request_loan(current_setting('test.c1')::uuid)->>'id', true);
select is(pg_temp.my_loan_cover('borrowed', current_setting('test.r1f')), null, 'a requester gets no Storage path');
select pg_temp.login('f6000000-0000-4000-8000-00000000000b');
select is(public.respond_to_loan_request(current_setting('test.r1f')::uuid, true)->'book'->>'cover_url', current_setting('test.cover'), 'the member who accepts sees the custom cover');
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select is(pg_temp.my_loan_cover('lent', current_setting('test.r1f')), current_setting('test.cover'), 'so does the rest of the lending library');
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
select is(pg_temp.my_loan_cover('borrowed', current_setting('test.r1f')), current_setting('test.cover'), 'and the borrower while the loan is active');
select pg_temp.login('f6000000-0000-4000-8000-000000000001');
select is(pg_temp.my_loan_cover('borrowed', current_setting('test.r1f')), current_setting('test.cover'), 'and the borrower''s library');
select pg_temp.login('f6000000-0000-4000-8000-000000000002');
select is(pg_temp.my_loan_cover('history', current_setting('test.r1g')), null, 'not a declined requester');
reset role;
select is((select count(*)::int from public.loans where copy_id = current_setting('test.c1')::uuid and cover_url_snapshot is not null), 0, 'the loans table still holds no Storage path');
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select public.return_loan(current_setting('test.r1f')::uuid);
select is(pg_temp.my_loan_cover('history', current_setting('test.r1f')), current_setting('test.cover'), 'after the return, the lender still sees it');
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
select is(pg_temp.my_loan_cover('history', current_setting('test.r1f')), null, 'the past borrower no longer does');

-- =============================================================================================
-- 2. The cooldown after a decline covers the book in that library, not only the copy
-- =============================================================================================
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select set_config('test.c2', pg_temp.copy('Nana', 'OL940002W')::text, true);
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
select set_config('test.r2', public.request_loan(current_setting('test.c2')::uuid)->>'id', true);
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select public.respond_to_loan_request(current_setting('test.r2')::uuid, false) is not null;
select set_config('test.c2b', pg_temp.copy('Nana', 'OL940002W')::text, true);
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.c2b')), 'PT429', 'request_cooldown', 'after a decline, the library''s other copy of the book cannot be asked for');
select throws_ok(format('select public.request_loan(p_household_id => %L, p_work_key => ''ol:OL940002W'')', current_setting('test.hh_l')), 'PT429', 'request_cooldown', 'nor the book by its work key');
select is((select count(*)::int from jsonb_array_elements(public.friends_with_work('ol:OL940002W')) r where (r->>'can_request')::boolean), 0, 'can_request is false for every copy of it');
select pg_temp.login('f6000000-0000-4000-8000-000000000002');
select is(public.request_loan(p_household_id => current_setting('test.hh_l')::uuid, p_work_key => 'ol:OL940002W')->>'status', 'requested', 'another friend can still ask');
reset role;
update private.loan_request_declines set at = now() - interval '8 days' where work_key = 'ol:OL940002W';
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
select is(public.request_loan(current_setting('test.c2b')::uuid)->>'status', 'requested', 'after 7 days, asking again works');

-- =============================================================================================
-- 3. Request / withdraw loops: 24-hour cooldown, notices capped per requester and library
-- =============================================================================================
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select set_config('test.c3', pg_temp.copy('Thérèse Raquin', 'OL940003W')::text, true);
select pg_temp.login('f6000000-0000-4000-8000-000000000003');
select set_config('test.r3', public.request_loan(current_setting('test.c3')::uuid)->>'id', true);
select is(public.cancel_loan_request(current_setting('test.r3')::uuid)->>'status', 'cancelled', 'Hugo withdraws his request');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.c3')), 'PT429', 'too_many_attempts', 'and cannot ask for the book again within 24 hours');
select throws_ok(format('select public.request_loan(p_household_id => %L, p_work_key => ''ol:OL940003W'')', current_setting('test.hh_l')), 'PT429', 'too_many_attempts', 'nor by its work key');
select is((select r->>'can_request' from jsonb_array_elements(public.friends_with_work('ol:OL940003W')) r), 'false', 'can_request says so');
-- Three more rounds a day apart: the fourth notice and later ones are not sent.
reset role;
update private.loan_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f6000000-0000-4000-8000-000000000003');
select public.cancel_loan_request((public.request_loan(current_setting('test.c3')::uuid)->>'id')::uuid) is not null;
reset role;
update private.loan_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f6000000-0000-4000-8000-000000000003');
select public.cancel_loan_request((public.request_loan(current_setting('test.c3')::uuid)->>'id')::uuid) is not null;
reset role;
update private.loan_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f6000000-0000-4000-8000-000000000003');
select is(public.request_loan(current_setting('test.c3')::uuid)->>'status', 'requested', 'the fourth request is created');
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select is((select count(*)::int from public.notifications where type = 'loan_requested' and payload->>'by_name' = 'Hugo'), 3, 'but the library is told 3 times at most');
select pg_temp.login('f6000000-0000-4000-8000-00000000000b');
select is((select count(*)::int from public.notifications where type = 'loan_requested' and payload->>'by_name' = 'Hugo'), 3, 'each of its members');

-- =============================================================================================
-- 4. A review's snapshot reaches friends only from a library they see
-- =============================================================================================
reset role;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('f6000000-0000-4000-8000-000000000004', 'paul-r@example.com', '{"display_name": "Paul"}', 'authenticated', 'authenticated'),
  ('f6000000-0000-4000-8000-000000000005', 'mia-r@example.com', '{"display_name": "Mia"}', 'authenticated', 'authenticated');
select set_config('test.hh_p', (select active_household_id::text from public.profiles where id = 'f6000000-0000-4000-8000-000000000004'), true);
insert into public.household_members (household_id, user_id, display_name) values
  (current_setting('test.hh_p')::uuid, 'f6000000-0000-4000-8000-000000000005', 'Mia');
insert into public.friendships (user_a, user_b, status) values
  ('f6000000-0000-4000-8000-000000000005', 'f6000000-0000-4000-8000-00000000000f', 'accepted');
update public.profiles set library_visibility = 'friends'
where id in ('f6000000-0000-4000-8000-000000000005', 'f6000000-0000-4000-8000-00000000000a');
select pg_temp.login('f6000000-0000-4000-8000-000000000004');
select public.set_household_friends_visibility(current_setting('test.hh_p')::uuid, 'private') is not null;
select public.add_copy(p_title => 'Le Petit Prince', p_ol_work_id => 'OL940004W', p_household_id => current_setting('test.hh_p')::uuid) is not null;
update public.copies set title_snapshot = 'Cadeau de mamie, coffre 3' where work_key = 'ol:OL940004W';
select pg_temp.login('f6000000-0000-4000-8000-000000000005');
select is(public.upsert_review((select id from public.household_members where user_id = 'f6000000-0000-4000-8000-000000000005' and household_id = current_setting('test.hh_p')::uuid), 'ol:OL940004W', 4)->>'title', 'Cadeau de mamie, coffre 3', 'Mia''s review takes the snapshot of her private library''s copy');
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
create temporary table fp4 as select public.friend_profile('f6000000-0000-4000-8000-000000000005') as j;
select is((select r->'book'->>'title' from fp4, jsonb_array_elements(j->'reviews') r where r->>'work_key' = 'ol:OL940004W'), null, 'a friend does not get the snapshot of a library they do not see');
select ok((select j::text !~ 'mamie' from fp4), 'the edited title appears nowhere');
select ok((select public.work_reviews('ol:OL940004W')::text !~ 'mamie'), 'nor in the reviews of the work');
-- A library the friend sees: its snapshot is shown.
select pg_temp.login('f6000000-0000-4000-8000-00000000000a');
select public.upsert_review((select id from public.household_members where user_id = 'f6000000-0000-4000-8000-00000000000a'), 'ol:OL940005W', 5, null, false, 'Bel-Ami', '{Maupassant}') is not null;
select pg_temp.login('f6000000-0000-4000-8000-00000000000f');
select is((select r->'book'->>'title' from jsonb_array_elements(public.friend_profile('f6000000-0000-4000-8000-00000000000a')->'reviews') r where r->>'work_key' = 'ol:OL940005W'), 'Bel-Ami', 'the snapshot of a library the friend sees is shown');

-- =============================================================================================
-- 5. remove_friend on my own pending request starts the same cooldown as cancel_friend_request
-- =============================================================================================
select pg_temp.login('f6000000-0000-4000-8000-000000000002');
select public.send_friend_request('f6000000-0000-4000-8000-000000000003') is not null;
select ok(public.remove_friend('f6000000-0000-4000-8000-000000000003'), 'Gaby withdraws her request through remove_friend');
select throws_ok($$select public.send_friend_request('f6000000-0000-4000-8000-000000000003')$$, 'PT429', 'too_many_attempts', 'and cannot ask again within 24 hours');
-- Removing a request received, or a friend, starts no cooldown.
select pg_temp.login('f6000000-0000-4000-8000-000000000004');
select public.send_friend_request('f6000000-0000-4000-8000-000000000002') is not null;
select pg_temp.login('f6000000-0000-4000-8000-000000000002');
select ok(public.remove_friend('f6000000-0000-4000-8000-000000000004'), 'Gaby removes a request she received');
select is(public.send_friend_request('f6000000-0000-4000-8000-000000000004')->>'relation', 'request_sent', 'and may still ask that person');

select * from finish();
rollback;
