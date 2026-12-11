-- Phase 4 security review fixes.
--   Library L: Léa (owner), Marc and Zoé (members). Fred and Gaby: Léa's friends. Sam and Tom:
--   Marc's friends. Nora: Zoé's friend. Xavier, Victor: strangers. Library O (private): Olivia
--   (owner), Mila (member, shares her activity), Felix: Mila's friend. Pia and Quentin: friend
--   request spam.
begin;
create extension if not exists pgtap with schema extensions;
select plan(59);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

-- A copy of Léa's library L (as Léa), its id.
create function pg_temp.copy(p_title text, p_work text, p_cover text default null) returns uuid
language sql as $$
  select (public.add_copy(p_title => p_title, p_ol_work_id => p_work, p_cover_url => p_cover,
    p_household_id => current_setting('test.hh_l')::uuid)).id;
$$;
grant execute on function pg_temp.copy(text, text, text) to authenticated;

create function pg_temp.loan_status(p_loan_id text) returns text
language sql security definer as $$
  select status from public.loans where id = p_loan_id::uuid;
$$;
grant execute on function pg_temp.loan_status(text) to authenticated;

create function pg_temp.explain_search() returns setof text
language plpgsql as $$
begin
  return query execute $q$
    explain select 1 from public.profiles p
    where private.search_text(p.display_name) like 'wqz%'
      or private.search_text(p.display_name) like '% wqz%'
  $q$;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('f5000000-0000-4000-8000-00000000000a', 'lea-x@example.com', '{"display_name": "Léa"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-00000000000b', 'marc-x@example.com', '{"display_name": "Marc"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000001', 'zoe-x@example.com', '{"display_name": "Zoé"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-00000000000f', 'fred-x@example.com', '{"display_name": "Fred"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000002', 'gaby-x@example.com', '{"display_name": "Gaby"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-00000000000c', 'sam-x@example.com', '{"display_name": "Sam"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000003', 'tom-x@example.com', '{"display_name": "Tom"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-00000000000e', 'nora-x@example.com', '{"display_name": "Nora"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000004', 'xavier-x@example.com', '{"display_name": "Xavier"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000005', 'victor-x@example.com', '{"display_name": "Victor"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000006', 'olivia-x@example.com', '{"display_name": "Olivia"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000007', 'mila-x@example.com', '{"display_name": "Mila"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000008', 'felix-x@example.com', '{"display_name": "Felix"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000009', 'pia-x@example.com', '{"display_name": "Pia Wqzk"}', 'authenticated', 'authenticated'),
  ('f5000000-0000-4000-8000-000000000010', 'quentin-x@example.com', '{"display_name": "Quentin Wqzk"}', 'authenticated', 'authenticated');
select set_config('test.hh_l', (select active_household_id::text from public.profiles where id = 'f5000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_o', (select active_household_id::text from public.profiles where id = 'f5000000-0000-4000-8000-000000000006'), true);
insert into public.household_members (household_id, user_id, display_name) values
  (current_setting('test.hh_l')::uuid, 'f5000000-0000-4000-8000-00000000000b', 'Marc'),
  (current_setting('test.hh_l')::uuid, 'f5000000-0000-4000-8000-000000000001', 'Zoé'),
  (current_setting('test.hh_o')::uuid, 'f5000000-0000-4000-8000-000000000007', 'Mila');
insert into public.friendships (user_a, user_b, status) values
  ('f5000000-0000-4000-8000-00000000000a', 'f5000000-0000-4000-8000-00000000000f', 'accepted'),
  ('f5000000-0000-4000-8000-00000000000a', 'f5000000-0000-4000-8000-000000000002', 'accepted'),
  ('f5000000-0000-4000-8000-00000000000b', 'f5000000-0000-4000-8000-00000000000c', 'accepted'),
  ('f5000000-0000-4000-8000-00000000000b', 'f5000000-0000-4000-8000-000000000003', 'accepted'),
  ('f5000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-00000000000e', 'accepted'),
  ('f5000000-0000-4000-8000-000000000007', 'f5000000-0000-4000-8000-000000000008', 'accepted');
update public.profiles set library_visibility = 'friends' where id = 'f5000000-0000-4000-8000-000000000007';

-- =============================================================================================
-- 1. Borrow requests do not freeze copies, and do not go stale
-- =============================================================================================
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select set_config('test.c1', pg_temp.copy('Germinal', 'OL930001W')::text, true);
select set_config('test.c2', pg_temp.copy('Nana', 'OL930002W')::text, true);
select set_config('test.c3', pg_temp.copy('Thérèse Raquin', 'OL930003W')::text, true);
select set_config('test.c4', pg_temp.copy('La Bête humaine', 'OL930004W')::text, true);
select set_config('test.c9', pg_temp.copy('L''Assommoir', 'OL930009W')::text, true);
select set_config('test.c10', pg_temp.copy('Au Bonheur des Dames', 'OL930010W')::text, true);
select set_config('test.c11', pg_temp.copy('La Curée', 'OL930011W')::text, true);
select set_config('test.c12', pg_temp.copy('Pot-Bouille', 'OL930012W')::text, true);
select set_config('test.c13', pg_temp.copy('L''Œuvre', 'OL930013W')::text, true);
select set_config('test.c14', pg_temp.copy('La Terre', 'OL930014W')::text, true);
select set_config('test.c15', pg_temp.copy('Le Rêve', 'OL930015W')::text, true);
select set_config('test.c16', pg_temp.copy('La Débâcle', 'OL930016W')::text, true);
select set_config('test.hh_l2', (public.create_household('Grenier')).id::text, true);

-- A request does not block the owner: lending to someone else declines it.
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select set_config('test.r1', public.request_loan(current_setting('test.c1')::uuid)->>'id', true);
select is((select r->>'availability' from jsonb_array_elements(public.friends_with_work('ol:OL930001W')) r), 'available', 'a requested copy is still available');
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select lives_ok(format('select public.lend_copy(%L, ''loan'', p_to_name => ''Paulette'')', current_setting('test.c1')), 'the owner lends a requested copy to someone else');
select is(pg_temp.loan_status(current_setting('test.r1')), 'declined', 'which declines the request');
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select is((select payload->>'by_name' from public.notifications where type = 'loan_declined' and payload->>'loan_id' = current_setting('test.r1')), 'Léa', 'the requester is told');

-- Several requesters on one copy; accepting one declines the others.
select set_config('test.r2f', public.request_loan(current_setting('test.c2')::uuid)->>'id', true);
select is(public.request_loan(current_setting('test.c2')::uuid)->>'id', current_setting('test.r2f'), 'asking again returns the same request');
select is((select r->>'can_request' from jsonb_array_elements(public.friends_with_work('ol:OL930002W')) r), 'false', 'no new request while mine is open');
select pg_temp.login('f5000000-0000-4000-8000-000000000002');
select is((select r->>'can_request' from jsonb_array_elements(public.friends_with_work('ol:OL930002W')) r), 'true', 'another friend can still ask');
select set_config('test.r2g', public.request_loan(current_setting('test.c2')::uuid)->>'id', true);
select is(pg_temp.loan_status(current_setting('test.r2g')), 'requested', 'two requests on one copy');
select pg_temp.login('f5000000-0000-4000-8000-00000000000b');
select is(public.respond_to_loan_request(current_setting('test.r2f')::uuid, true)->>'status', 'active', 'Marc accepts Fred''s');
select is(pg_temp.loan_status(current_setting('test.r2g')), 'declined', 'Gaby''s is declined');
select pg_temp.login('f5000000-0000-4000-8000-000000000002');
select is((select payload->>'by_name' from public.notifications where type = 'loan_declined' and payload->>'loan_id' = current_setting('test.r2g')), 'Marc', 'and Gaby is told');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.c2')), 'PT409', 'copy_not_available', 'a lent copy cannot be asked for');

-- Moving a requested copy declines its requests, without cooldown.
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select set_config('test.r3', public.request_loan(current_setting('test.c3')::uuid)->>'id', true);
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select lives_ok(format('select public.move_copy(%L, %L)', current_setting('test.c3'), current_setting('test.hh_l2')), 'the owner moves a requested copy');
select is(pg_temp.loan_status(current_setting('test.r3')), 'declined', 'which declines the request');
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select is(public.request_loan(current_setting('test.c3')::uuid)->>'status', 'requested', 'an automatic decline has no cooldown');

-- Accepting re-checks the copy.
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select public.lend_copy(current_setting('test.c4')::uuid, 'loan', p_to_user_id => 'f5000000-0000-4000-8000-00000000000f');
reset role;
insert into public.loans (copy_id, type, from_household_id, to_user_id, to_household_id, status, title_snapshot, work_key)
select current_setting('test.c4')::uuid, 'loan', current_setting('test.hh_l')::uuid, 'f5000000-0000-4000-8000-000000000002',
  (select active_household_id from public.profiles where id = 'f5000000-0000-4000-8000-000000000002'), 'requested', 'La Bête humaine', 'ol:OL930004W';
select pg_temp.login('f5000000-0000-4000-8000-00000000000b');
select throws_ok(format('select public.respond_to_loan_request(%L, true)', (select id from public.loans where copy_id = current_setting('test.c4')::uuid and status = 'requested')),
  'PT409', 'copy_not_available', 'a request is not accepted while the copy is offered to someone else');

-- Cooldown after a decline.
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select set_config('test.r9', public.request_loan(current_setting('test.c9')::uuid)->>'id', true);
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select public.respond_to_loan_request(current_setting('test.r9')::uuid, false);
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select throws_ok(format('select public.request_loan(%L)', current_setting('test.c9')), 'PT429', 'request_cooldown', 'no new request for 7 days after a decline');
select throws_ok(format('select public.request_loan(p_household_id => %L, p_work_key => ''ol:OL930009W'')', current_setting('test.hh_l')), 'PT429', 'request_cooldown', 'nor through the work');
select is((select r->>'can_request' from jsonb_array_elements(public.friends_with_work('ol:OL930009W')) r), 'false', 'can_request says so');
reset role;
update private.loan_request_declines set at = now() - interval '8 days' where copy_id = current_setting('test.c9')::uuid;
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select is(public.request_loan(current_setting('test.c9')::uuid)->>'status', 'requested', 'after 7 days, asking again works');

-- Deleting a copy declines its requests.
select set_config('test.r10', public.request_loan(current_setting('test.c10')::uuid)->>'id', true);
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
delete from public.copies where id = current_setting('test.c10')::uuid;
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select is((select count(*)::int from public.notifications where type = 'loan_declined' and payload->>'loan_id' = current_setting('test.r10')), 1, 'deleting the copy declines the request');

-- Expiry after 14 days.
select pg_temp.login('f5000000-0000-4000-8000-000000000002');
select set_config('test.r11', public.request_loan(current_setting('test.c11')::uuid)->>'id', true);
reset role;
update public.loans set created_at = now() - interval '15 days' where id = current_setting('test.r11')::uuid;
select is(private.expire_loan_requests(), 1, 'the daily job expires old requests');
select is(pg_temp.loan_status(current_setting('test.r11')), 'expired', 'status expired');
select ok((select count(*) = 1 from cron.job where jobname = 'exlibris_expire_loan_requests'), 'scheduled daily');
select pg_temp.login('f5000000-0000-4000-8000-000000000002');
select is((select h->>'status' from jsonb_array_elements(public.my_loans()->'history') h where h->>'id' = current_setting('test.r11')), 'expired', 'in the requester''s history');

-- The requester joins the library.
select pg_temp.login('f5000000-0000-4000-8000-000000000003');
select set_config('test.r12', public.request_loan(current_setting('test.c12')::uuid)->>'id', true);
reset role;
insert into public.household_members (household_id, user_id, display_name)
values (current_setting('test.hh_l')::uuid, 'f5000000-0000-4000-8000-000000000003', 'Tom');
select is(pg_temp.loan_status(current_setting('test.r12')), 'cancelled', 'joining the library cancels my requests to it');

-- Account deletion: a member's pending offers and invites (Phase 3 residual gap).
select pg_temp.login('f5000000-0000-4000-8000-000000000001');
select set_config('test.z15', public.lend_copy(current_setting('test.c15')::uuid, 'loan', p_to_user_id => 'f5000000-0000-4000-8000-00000000000e')->'loan'->>'id', true);
select set_config('test.z16', public.lend_copy(current_setting('test.c16')::uuid, 'gift')->'loan'->>'id', true);
reset role;
delete from auth.users where id = 'f5000000-0000-4000-8000-000000000001';
select is(pg_temp.loan_status(current_setting('test.z15')), 'cancelled', 'a deleted member''s pending offer is cancelled');
select is(pg_temp.loan_status(current_setting('test.z16')), 'cancelled', 'and their pending gift by invite');
select is((select count(*)::int from public.invites where loan_id = current_setting('test.z16')::uuid and revoked_at is null), 0, 'no live invite left');
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select lives_ok(format('select public.lend_copy(%L, ''loan'', p_to_name => ''Paulette'')', current_setting('test.c15')), 'the copy can be lent again');

-- Account deletion of the requester.
select pg_temp.login('f5000000-0000-4000-8000-000000000002');
select set_config('test.r14', public.request_loan(current_setting('test.c14')::uuid)->>'id', true);
reset role;
delete from auth.users where id = 'f5000000-0000-4000-8000-000000000002';
select is(pg_temp.loan_status(current_setting('test.r14')), 'cancelled', 'deleting the requester''s account cancels the request');

-- The friend through whom the library was visible leaves it.
select pg_temp.login('f5000000-0000-4000-8000-00000000000c');
select set_config('test.r13', public.request_loan(current_setting('test.c13')::uuid)->>'id', true);
select pg_temp.login('f5000000-0000-4000-8000-00000000000b');
select public.leave_household(current_setting('test.hh_l')::uuid);
select is(pg_temp.loan_status(current_setting('test.r13')), 'cancelled', 'Marc leaves: Sam''s request is cancelled');
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select is((select count(*)::int from jsonb_array_elements(public.my_loans()->'lent') l where l->>'id' = current_setting('test.r13')), 0, 'the owner no longer sees a request from a stranger');

-- =============================================================================================
-- 2. friend_profile names works from visible libraries only
-- =============================================================================================
select pg_temp.login('f5000000-0000-4000-8000-000000000006');
select public.set_household_friends_visibility(current_setting('test.hh_o')::uuid, 'private');
insert into public.custom_books (household_id, title, authors) values (current_setting('test.hh_o')::uuid, 'Journal intime de Mila', '{Mila}');
insert into public.copies (household_id, custom_book_id, title_snapshot, authors_snapshot)
  select current_setting('test.hh_o')::uuid, id, title, authors from public.custom_books where title = 'Journal intime de Mila';
select set_config('test.journal', (select work_key from public.copies where title_snapshot = 'Journal intime de Mila'), true);
select set_config('test.me_mila', (select id::text from public.household_members where user_id = 'f5000000-0000-4000-8000-000000000007' and household_id = current_setting('test.hh_o')::uuid), true);
select pg_temp.login('f5000000-0000-4000-8000-000000000007');
select public.set_read_status(current_setting('test.me_mila')::uuid, current_setting('test.journal'), 'read');
select public.upsert_review(current_setting('test.me_mila')::uuid, current_setting('test.journal'), 5, 'Souvenirs');
select pg_temp.login('f5000000-0000-4000-8000-000000000008');
create temporary table fp as select public.friend_profile('f5000000-0000-4000-8000-000000000007') as j;
select is((select r->'book' from fp, jsonb_array_elements(j->'recent_reads') r where r->>'work_key' = current_setting('test.journal')), 'null'::jsonb, 'a read of a private library''s custom book is unnamed');
select is((select r->'book'->>'title' from fp, jsonb_array_elements(j->'reviews') r where r->>'work_key' = current_setting('test.journal')), null, 'and so is its review');
select ok((select j::text !~ 'Journal intime' from fp), 'the title appears nowhere');

-- =============================================================================================
-- 3. work_snapshot never reads another library
-- =============================================================================================
select pg_temp.login('f5000000-0000-4000-8000-000000000005');
select public.add_copy(p_title => 'Le Petit Prince', p_ol_work_id => 'OL930050W', p_cover_url => 'https://covers.openlibrary.org/b/id/50-M.jpg');
update public.copies set title_snapshot = 'PRIVÉ : coffre 42' where ol_work_id = 'OL930050W';
select pg_temp.login('f5000000-0000-4000-8000-000000000004');
select set_config('test.me_xavier', (select id::text from public.household_members where user_id = 'f5000000-0000-4000-8000-000000000004'), true);
select is((select r - 'created_at' - 'updated_at' from (select public.upsert_review(current_setting('test.me_xavier')::uuid, 'ol:OL930050W', 3) as r) x),
  jsonb_build_object('member_id', current_setting('test.me_xavier'), 'work_key', 'ol:OL930050W', 'rating', 3, 'comment', null, 'private', false, 'title', null, 'authors', '[]'::jsonb, 'cover_url', null),
  'a stranger''s review takes nothing from another library');

-- =============================================================================================
-- 4. Covers shown to non-members
-- =============================================================================================
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select pg_temp.copy('Tracker', 'OL930060W', 'https://tracker.example/p.gif');
select pg_temp.copy('Open Library', 'OL930061W', 'https://covers.openlibrary.org/b/id/61-M.jpg');
select pg_temp.copy('Faux', 'OL930062W', 'https://covers.openlibrary.org.evil.example/x.jpg');
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select is((select i->>'cover_url' from jsonb_array_elements(public.friend_library_copies(current_setting('test.hh_l')::uuid, 'tracker')->'items') i), null, 'friend copies: another host gives null');
select is((select i->>'cover_url' from jsonb_array_elements(public.friend_library_copies(current_setting('test.hh_l')::uuid, 'open library')->'items') i), 'https://covers.openlibrary.org/b/id/61-M.jpg', 'an Open Library cover is kept');
select is((select i->>'cover_url' from jsonb_array_elements(public.friend_library_copies(current_setting('test.hh_l')::uuid, 'faux')->'items') i), null, 'a look-alike host gives null');
select is((select r->>'cover_url' from jsonb_array_elements(public.friends_with_work('ol:OL930060W')) r), null, 'who has this book: same rule');
select set_config('test.me_fred', (select id::text from public.household_members where user_id = 'f5000000-0000-4000-8000-00000000000f'), true);
select is(public.upsert_review(current_setting('test.me_fred')::uuid, 'ol:OL930070W', 4, null, false, 'Ailleurs', '{X}', 'https://tracker.example/r.gif')->>'cover_url', null, 'a review snapshot keeps no tracking cover');
select pg_temp.login('f5000000-0000-4000-8000-00000000000a');
select is((select cover_url_snapshot from public.copies where title_snapshot = 'Tracker'), 'https://tracker.example/p.gif', 'the library keeps its own value');

-- =============================================================================================
-- 5. Loans keep no Storage path
-- =============================================================================================
select set_config('test.c_storage', pg_temp.copy('Couverture maison', 'OL930080W', current_setting('test.hh_l') || '/maison.jpg')::text, true);
select set_config('test.c_storage2', pg_temp.copy('Autre maison', 'OL930081W', current_setting('test.hh_l') || '/autre.jpg')::text, true);
select set_config('test.offer2', public.lend_copy(current_setting('test.c_storage2')::uuid, 'loan', p_to_user_id => 'f5000000-0000-4000-8000-00000000000f')->'loan'->>'id', true);
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select is((select l->'book'->>'cover_url' from jsonb_array_elements(public.my_loans()->'borrowed') l where l->>'id' = current_setting('test.offer2')), null, 'an offer shows no Storage path to its recipient');
select is(public.request_loan(current_setting('test.c_storage')::uuid)->'book'->>'cover_url', null, 'a request stores no Storage path');
reset role;
select is((select count(*)::int from public.loans where cover_url_snapshot is not null and cover_url_snapshot !~ '^https://covers\.openlibrary\.org/'), 0, 'no loan holds another cover');

-- =============================================================================================
-- 6. Friend request spam
-- =============================================================================================
select pg_temp.login('f5000000-0000-4000-8000-000000000009');
select public.send_friend_request('f5000000-0000-4000-8000-000000000010');
select ok(public.cancel_friend_request('f5000000-0000-4000-8000-000000000010'), 'Pia withdraws her request');
select throws_ok($$select public.send_friend_request('f5000000-0000-4000-8000-000000000010')$$, 'PT429', 'too_many_attempts', 'and cannot ask again within 24 hours');
-- Three more rounds a day apart: the fourth notification and later ones are not sent.
reset role;
update private.friend_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f5000000-0000-4000-8000-000000000009');
select public.send_friend_request('f5000000-0000-4000-8000-000000000010');
select public.cancel_friend_request('f5000000-0000-4000-8000-000000000010');
reset role;
update private.friend_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f5000000-0000-4000-8000-000000000009');
select public.send_friend_request('f5000000-0000-4000-8000-000000000010');
select public.cancel_friend_request('f5000000-0000-4000-8000-000000000010');
reset role;
update private.friend_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f5000000-0000-4000-8000-000000000009');
select is(public.send_friend_request('f5000000-0000-4000-8000-000000000010')->>'relation', 'request_sent', 'the fourth request is created');
select pg_temp.login('f5000000-0000-4000-8000-000000000010');
select is((select count(*)::int from public.notifications where type = 'friend_request'), 3, 'but the person is told 3 times at most');

-- =============================================================================================
-- 7. search_people
-- =============================================================================================
select pg_temp.login('f5000000-0000-4000-8000-000000000009');
select throws_ok($$select public.search_people('ab')$$, '22023', 'invalid_query', 'at least 3 letters');
select throws_ok($$select public.search_people(' é1-2 ')$$, '22023', 'invalid_query', 'digits and signs do not count');
select is((select r->>'display_name' from jsonb_array_elements(public.search_people('wqz')) r), 'Quentin Wqzk', '3 letters are enough');
reset role;
select ok(exists (select 1 from pg_indexes where indexname = 'profiles_display_name_search_idx'), 'the searched name is indexed');
set local enable_seqscan = off;
select ok((select string_agg(x, ' ') from (select * from pg_temp.explain_search()) e(x)) ~ 'profiles_display_name_search_idx', 'and the search uses the index');
reset enable_seqscan;

-- =============================================================================================
-- 8. Reviews are written through the RPCs only
-- =============================================================================================
select pg_temp.login('f5000000-0000-4000-8000-00000000000f');
select throws_ok(format('insert into public.reviews (member_id, work_key, rating, comment) values (%L, ''ol:OL930090W'', 3, %L)', current_setting('test.me_fred'), repeat('a', 5000)), '42501', null, 'no direct insert');
select throws_ok(format('update public.reviews set visibility = ''public'' where member_id = %L', current_setting('test.me_fred')), '42501', null, 'no direct update');
select throws_ok(format('delete from public.reviews where member_id = %L', current_setting('test.me_fred')), '42501', null, 'no direct delete');
select ok(public.delete_review(current_setting('test.me_fred')::uuid, 'ol:OL930070W'), 'delete_review still works');

select * from finish();
rollback;
