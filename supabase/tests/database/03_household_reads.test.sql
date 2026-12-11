-- Exit criterion of Phase 1: two profiles of one household see the same copies, each with their
-- own reading statuses. Also: the write rules of reads and the managed-profile RPCs.
--   Household A: Alice (owner), Bob (member), Léa (managed profile).
--   Household C: Carol (owner).
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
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

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a0000000-0000-4000-8000-00000000000a', 'alice@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000b', 'bob@example.com', '{"display_name": "Bob"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000c', 'carol@example.com', '{"display_name": "Carol"}', 'authenticated', 'authenticated');

select set_config('test.hh_a', (select active_household_id::text from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'), true);
insert into public.household_members (household_id, user_id, display_name, role)
values (current_setting('test.hh_a')::uuid, 'a0000000-0000-4000-8000-00000000000b', 'Bob', 'member');
select set_config('test.alice', (select id::text from public.household_members where user_id = 'a0000000-0000-4000-8000-00000000000a'), true);
select set_config('test.bob', (select id::text from public.household_members where user_id = 'a0000000-0000-4000-8000-00000000000b' and household_id = current_setting('test.hh_a')::uuid), true);

-- ---------------------------------------------------------------------------------------------
-- Alice adds books and a managed profile
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');

select set_config('test.lea', (select (public.create_managed_profile('  Léa  ')).id::text), true);
select is(
  (select display_name from public.household_members where id = current_setting('test.lea')::uuid),
  'Léa', 'create_managed_profile trims the name'
);
select results_eq(
  $$ select is_managed, user_id, role, household_id from public.household_members where id = current_setting('test.lea')::uuid $$,
  $$ values (true, null::uuid, 'member'::text, current_setting('test.hh_a')::uuid) $$,
  'the managed profile has no user and joins the active household'
);
select throws_ok($$ select public.create_managed_profile('   ') $$, '22023', 'display_name_required', 'a managed profile needs a name');

select set_config('test.copy_pp', (select (public.add_copy(
  p_title => 'Le Petit Prince', p_authors => array['Antoine de Saint-Exupéry'],
  p_ol_work_id => 'OL45883W', p_ol_edition_id => 'OL7353617M', p_isbn => '9782070612758',
  p_cover_url => 'https://covers.openlibrary.org/b/id/10708272-M.jpg',
  p_location => 'Salon', p_added_via => 'isbn')).id::text), true);
select set_config('test.copy_custom', (select (public.add_copy(
  p_title => 'Carnet de famille', p_authors => array['Mamie'], p_isbn => '9780306406157')).id::text), true);

select results_eq(
  $$ select work_key, household_id, added_via, location, title_snapshot from public.copies where id = current_setting('test.copy_pp')::uuid $$,
  $$ values ('ol:OL45883W'::text, current_setting('test.hh_a')::uuid, 'isbn'::text, 'Salon'::text, 'Le Petit Prince'::text) $$,
  'add_copy stores a catalogue copy in the active household'
);
select results_eq(
  $$ select b.title, b.authors, b.isbn, b.source, b.household_id from public.copies c
     join public.custom_books b on b.id = c.custom_book_id where c.id = current_setting('test.copy_custom')::uuid $$,
  $$ values ('Carnet de famille'::text, array['Mamie'], '9780306406157'::text, 'manual'::text, current_setting('test.hh_a')::uuid) $$,
  'add_copy creates the custom book in the same call'
);
select set_config('test.custom_book', (select custom_book_id::text from public.copies where id = current_setting('test.copy_custom')::uuid), true);
select is(
  (select title_snapshot from public.add_copy(p_custom_book_id => current_setting('test.custom_book')::uuid, p_location => 'Chambre')),
  'Carnet de famille', 'a second copy of a custom book reuses its title'
);
select throws_ok($$ select public.add_copy(p_ol_work_id => 'OL1W') $$, '22023', 'title_required', 'a catalogue copy needs its title snapshot');
select throws_ok($$ select public.add_copy(p_title => 'x', p_ol_work_id => 'OL1W', p_custom_book_id => current_setting('test.custom_book')::uuid) $$,
  '22023', 'invalid_book_reference', 'a copy is either catalogue or custom');

-- Alice sets her own status and Léa's.
select is((public.set_read_status(current_setting('test.alice')::uuid, 'ol:OL45883W', 'read', '2026-01-15')).finished_at, '2026-01-15'::date,
  'Alice marks the book read with a date');
select is((public.set_read_status(current_setting('test.lea')::uuid, 'ol:OL45883W', 'to_read')).status, 'to_read',
  'Alice sets a status for the managed profile Léa');
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- Bob: same household, same copies, his own statuses
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('a0000000-0000-4000-8000-00000000000b');
select set_config('test.alice_copies', (select string_agg(id::text, ',' order by id) from public.copies), true);
select pg_temp.logout();
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select is(
  (select string_agg(id::text, ',' order by id) from public.copies),
  current_setting('test.alice_copies'),
  'EXIT CRITERION: Alice and Bob see exactly the same copies'
);
select pg_temp.logout();

select pg_temp.login('a0000000-0000-4000-8000-00000000000b');
select is((select count(*)::int from public.copies), 3, 'Bob sees the three copies of the household');
select is((public.set_read_status(current_setting('test.bob')::uuid, 'ol:OL45883W', 'reading')).status, 'reading',
  'Bob sets his own status on the same work');
select results_eq(
  $$ select member_id, status from public.reads where work_key = 'ol:OL45883W' order by status $$,
  $$ values (current_setting('test.alice')::uuid, 'read'::text),
            (current_setting('test.bob')::uuid, 'reading'::text),
            (current_setting('test.lea')::uuid, 'to_read'::text) $$,
  'EXIT CRITERION: each profile keeps its own reading status for the same work'
);
select results_eq(
  $$ select d -> 'read_by', d -> 'reading_by', d -> 'to_read_by'
     from public.library_documents(array[current_setting('test.copy_pp')::uuid]) d $$,
  $$ values (jsonb_build_array(current_setting('test.alice')), jsonb_build_array(current_setting('test.bob')), jsonb_build_array(current_setting('test.lea'))) $$,
  'the library document lists the readers per status'
);
select is((public.set_read_status(current_setting('test.lea')::uuid, 'ol:OL45883W', 'reading')).status, 'reading',
  'Bob may also set the status of the managed profile Léa');
select throws_ok(
  $$ select public.set_read_status(current_setting('test.alice')::uuid, 'ol:OL45883W', 'to_read') $$,
  '42501', 'not_allowed', 'Bob cannot set the status of Alice (a member with an account)'
);
select throws_ok(
  $$ insert into public.reads (member_id, work_key, status) values (current_setting('test.alice')::uuid, 'ol:OL1W', 'read') $$,
  '42501', null, 'Bob cannot insert a read for Alice directly either'
);
update public.reads set status = 'to_read' where member_id = current_setting('test.alice')::uuid;
select throws_ok(
  $$ insert into public.reviews (member_id, work_key, rating) values (current_setting('test.alice')::uuid, 'ol:OL45883W', 1) $$,
  '42501', null, 'Bob cannot review in Alice''s name'
);
select lives_ok(
  $$ insert into public.reviews (member_id, work_key, rating) values (current_setting('test.bob')::uuid, 'ol:OL45883W', 4) $$,
  'Bob reviews in his own name'
);
select throws_ok(
  $$ select public.set_read_status(current_setting('test.bob')::uuid, 'OL45883W', 'read') $$,
  '22023', 'invalid_work_key', 'set_read_status validates the work key'
);
select is(
  (public.set_read_status(current_setting('test.bob')::uuid, 'ol:OL45883W', null)),
  null::public.reads, 'a null status clears the reading status'
);
select is(
  (public.rename_household_member(current_setting('test.lea')::uuid, 'Léa D.')).display_name,
  'Léa D.', 'Bob renames the managed profile'
);
select throws_ok(
  $$ select public.rename_household_member(current_setting('test.alice')::uuid, 'Alicia') $$,
  '42501', 'not_allowed', 'Bob cannot rename Alice'
);
select throws_ok(
  $$ select public.delete_managed_profile(current_setting('test.alice')::uuid) $$,
  '42501', 'not_allowed', 'delete_managed_profile refuses a member with an account'
);
select pg_temp.logout();

select is(
  (select status from public.reads where member_id = current_setting('test.alice')::uuid),
  'read', 'Bob''s direct update did not change Alice''s status'
);

-- Deleting the managed profile removes its statuses and refreshes the library document.
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select lives_ok($$ select public.delete_managed_profile(current_setting('test.lea')::uuid) $$, 'Alice deletes the managed profile');
select pg_temp.logout();
select is((select count(*)::int from public.reads where member_id = current_setting('test.lea')::uuid), 0,
  'the reads of a deleted profile are gone');
select ok(
  (select count(*) > 0 from private.library_outbox where copy_id = current_setting('test.copy_pp')::uuid),
  'deleting a profile with statuses enqueues the copies for sync'
);

select * from finish();
rollback;
