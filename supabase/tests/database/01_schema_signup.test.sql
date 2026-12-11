-- Schema invariants, CHECK constraints and the sign-up trigger.
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

-- RLS is on for every table of the exposed schema.
select is(
  (select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity),
  0,
  'every public table has row level security enabled'
);
select is(
  (select count(*)::int from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'anon'),
  0,
  'the anon role has no privilege on any public table'
);
select has_table('private'::name, 'library_outbox'::name, 'outbox lives in the private schema');

-- ---------------------------------------------------------------------------------------------
-- Sign-up trigger
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a0000000-0000-4000-8000-000000000001', 'alice@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000002', 'bob.martin@example.com', '{}', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000003', 'carol@example.com', '{"full_name": "Carol Dupont"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-000000000004', null, '{}', 'authenticated', 'authenticated');

select is(
  (select display_name from public.profiles where id = 'a0000000-0000-4000-8000-000000000001'),
  'Alice', 'display name comes from display_name metadata'
);
select is(
  (select display_name from public.profiles where id = 'a0000000-0000-4000-8000-000000000002'),
  'bob.martin', 'without metadata, display name is the email local part'
);
select is(
  (select display_name from public.profiles where id = 'a0000000-0000-4000-8000-000000000003'),
  'Carol Dupont', 'full_name metadata is used (Apple, OAuth)'
);
select is(
  (select display_name from public.profiles where id = 'a0000000-0000-4000-8000-000000000004'),
  'Lecteur', 'no metadata and no email: fallback name'
);
select is(
  (select library_visibility from public.profiles where id = 'a0000000-0000-4000-8000-000000000001'),
  'friends', 'library visibility defaults to friends'
);
select is(
  (select count(*)::int from public.households h
   join public.profiles p on p.active_household_id = h.id
   where p.id = 'a0000000-0000-4000-8000-000000000001'
     and h.created_by = p.id and h.name = 'Bibliothèque de Alice'),
  1, 'a default household is created and set as active'
);
select results_eq(
  $$ select m.role, m.is_managed, m.display_name from public.household_members m
     join public.profiles p on p.active_household_id = m.household_id
     where p.id = 'a0000000-0000-4000-8000-000000000001' $$,
  $$ values ('owner'::text, false, 'Alice'::text) $$,
  'the user is the owner and only member of the new household'
);
select is(
  (select count(*)::int from public.household_members where user_id = 'a0000000-0000-4000-8000-000000000001'),
  1, 'exactly one membership after sign-up'
);
select is(
  (select count(*)::int from public.households
    where created_by::text like 'a0000000-0000-4000-8000-00000000000_'),
  4, 'one household per new user'
);

-- ---------------------------------------------------------------------------------------------
-- CHECK constraints
-- ---------------------------------------------------------------------------------------------
select set_config('test.household', (select active_household_id::text from public.profiles where id = 'a0000000-0000-4000-8000-000000000001'), true);
insert into public.custom_books (id, household_id, title)
values ('c0000000-0000-4000-8000-000000000001', current_setting('test.household')::uuid, 'Carnet');

select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, custom_book_id, title_snapshot)
     values (current_setting('test.household')::uuid, 'OL1W', 'c0000000-0000-4000-8000-000000000001', 'x') $$,
  '23514', null, 'a copy cannot be both a catalogue work and a custom book'
);
select throws_ok(
  $$ insert into public.copies (household_id, title_snapshot)
     values (current_setting('test.household')::uuid, 'x') $$,
  '23514', null, 'a copy must be a catalogue work or a custom book'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot)
     values (current_setting('test.household')::uuid, 'OL1M', 'x') $$,
  '23514', null, 'ol_work_id must be an Open Library work id'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, isbn, title_snapshot)
     values (current_setting('test.household')::uuid, 'OL1W', '2070612759', 'x') $$,
  '23514', null, 'isbn must be a normalised ISBN-13'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, status, title_snapshot)
     values (current_setting('test.household')::uuid, 'OL1W', 'lost', 'x') $$,
  '23514', null, 'status is home, lent_out or given_away'
);
select lives_ok(
  $$ insert into public.copies (id, household_id, ol_work_id, title_snapshot)
     values ('d0000000-0000-4000-8000-000000000001', current_setting('test.household')::uuid, 'OL45883W', 'Le Petit Prince') $$,
  'a valid catalogue copy is accepted'
);
select is(
  (select work_key from public.copies where id = 'd0000000-0000-4000-8000-000000000001'),
  'ol:OL45883W', 'work_key of a catalogue copy is ol:<work id>'
);
select is(
  (select type from public.copy_events where copy_id = 'd0000000-0000-4000-8000-000000000001'),
  'added', 'adding a copy records an added provenance event'
);
insert into public.copies (id, household_id, custom_book_id, title_snapshot)
values ('d0000000-0000-4000-8000-000000000002', current_setting('test.household')::uuid, 'c0000000-0000-4000-8000-000000000001', 'Carnet');
select is(
  (select work_key from public.copies where id = 'd0000000-0000-4000-8000-000000000002'),
  'custom:c0000000-0000-4000-8000-000000000001', 'work_key of a custom copy is custom:<uuid>'
);
select throws_ok(
  $$ insert into public.copies (household_id, custom_book_id, title_snapshot)
     select active_household_id, 'c0000000-0000-4000-8000-000000000001', 'x'
     from public.profiles where id = 'a0000000-0000-4000-8000-000000000003' $$,
  '23503', 'custom_book_not_in_household', 'a copy cannot use the custom book of another household'
);

select set_config('test.member', (select id::text from public.household_members where user_id = 'a0000000-0000-4000-8000-000000000001'), true);
select throws_ok(
  $$ insert into public.reads (member_id, work_key, status)
     values (current_setting('test.member')::uuid, 'OL45883W', 'read') $$,
  '23514', null, 'reads.work_key must be prefixed'
);
select throws_ok(
  $$ insert into public.reads (member_id, work_key, status)
     values (current_setting('test.member')::uuid, 'custom:not-a-uuid', 'read') $$,
  '23514', null, 'custom work keys carry a uuid'
);
select throws_ok(
  $$ insert into public.reads (member_id, work_key, status)
     values (current_setting('test.member')::uuid, 'ol:OL45883W', 'finished') $$,
  '23514', null, 'read status is to_read, reading or read'
);
select throws_ok(
  $$ insert into public.reviews (member_id, work_key, rating)
     values (current_setting('test.member')::uuid, 'ol:OL45883W', 6) $$,
  '23514', null, 'ratings are between 1 and 5'
);
select throws_ok(
  $$ insert into public.household_members (household_id, user_id, display_name, is_managed)
     values (current_setting('test.household')::uuid, 'a0000000-0000-4000-8000-000000000003', 'X', true) $$,
  '23514', null, 'a managed profile has no user'
);
select throws_ok(
  $$ insert into public.household_members (household_id, user_id, display_name, is_managed)
     values (current_setting('test.household')::uuid, null, 'X', false) $$,
  '23514', null, 'a member without user must be managed'
);
select throws_ok(
  $$ update public.profiles set library_visibility = 'everyone'
     where id = 'a0000000-0000-4000-8000-000000000001' $$,
  '23514', null, 'library visibility is private, friends or public'
);
select throws_ok(
  $$ insert into public.friendships (user_a, user_b)
     values ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001') $$,
  '23514', null, 'no friendship with oneself'
);

select * from finish();
rollback;
