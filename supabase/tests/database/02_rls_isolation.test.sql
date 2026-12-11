-- Isolation between households: two households, three users, one managed profile.
--   Household A: Alice (owner), Bob (member), Léa (managed profile).
--   Household C: Carol (owner).
begin;
create extension if not exists pgtap with schema extensions;
select plan(32);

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
select set_config('test.hh_c', (select active_household_id::text from public.profiles where id = 'a0000000-0000-4000-8000-00000000000c'), true);

-- Bob joins household A (invitations arrive in Phase 3).
insert into public.household_members (household_id, user_id, display_name, role)
values (current_setting('test.hh_a')::uuid, 'a0000000-0000-4000-8000-00000000000b', 'Bob', 'member');

-- Alice fills household A.
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select set_config('test.lea', (select (public.create_managed_profile('Léa')).id::text), true);
select set_config('test.copy_a', (select (public.add_copy(p_title => 'Le Petit Prince', p_ol_work_id => 'OL45883W', p_added_via => 'search')).id::text), true);
select set_config('test.custom_copy_a', (select (public.add_copy(p_title => 'Carnet de famille')).id::text), true);
select set_config('test.alice_member', (select id::text from public.household_members where user_id = 'a0000000-0000-4000-8000-00000000000a' and household_id = current_setting('test.hh_a')::uuid), true);
select public.set_read_status(current_setting('test.alice_member')::uuid, 'ol:OL45883W', 'read');
select public.set_read_status(current_setting('test.lea')::uuid, 'ol:OL45883W', 'to_read');
insert into public.reviews (member_id, work_key, rating) values (current_setting('test.alice_member')::uuid, 'ol:OL45883W', 5);
insert into public.scan_sessions (id, household_id) values ('e0000000-0000-4000-8000-000000000001', current_setting('test.hh_a')::uuid);
insert into public.scan_photos (id, session_id, storage_path) values ('e0000000-0000-4000-8000-000000000002', 'e0000000-0000-4000-8000-000000000001', 'scans/a/1.jpg');
insert into public.scan_items (photo_id, raw_title) values ('e0000000-0000-4000-8000-000000000002', 'Le Petit Prince');
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- Carol (household C) sees nothing of household A
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('a0000000-0000-4000-8000-00000000000c');

select is_empty($$ select 1 from public.copies $$, 'Carol sees no copy');
select is_empty($$ select 1 from public.custom_books $$, 'Carol sees no custom book');
select is_empty($$ select 1 from public.reads $$, 'Carol sees no reading status');
select is_empty($$ select 1 from public.reviews $$, 'Carol sees no review');
select is_empty($$ select 1 from public.copy_events $$, 'Carol sees no provenance event');
select is_empty($$ select 1 from public.scan_sessions union all select 1 from public.scan_photos union all select 1 from public.scan_items $$, 'Carol sees no scan');
select results_eq(
  $$ select household_id from public.household_members $$,
  $$ values (current_setting('test.hh_c')::uuid) $$,
  'Carol only sees the members of her own household'
);
select results_eq(
  $$ select id from public.households $$,
  $$ values (current_setting('test.hh_c')::uuid) $$,
  'Carol only sees her own household'
);
select results_eq(
  $$ select id from public.profiles $$,
  $$ values ('a0000000-0000-4000-8000-00000000000c'::uuid) $$,
  'Carol only sees her own profile'
);
select is_empty(
  $$ select public.library_documents(array[current_setting('test.copy_a')::uuid]) $$,
  'library_documents gives Carol nothing for a copy of household A'
);
select is(
  public.my_household_ids(),
  array[current_setting('test.hh_c')::uuid],
  'my_household_ids returns Carol''s household only'
);

select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot)
     values (current_setting('test.hh_a')::uuid, 'OL1W', 'Intrus') $$,
  '42501', null, 'Carol cannot insert a copy into household A'
);
select throws_ok(
  $$ select public.add_copy(p_title => 'Intrus', p_ol_work_id => 'OL1W', p_household_id => current_setting('test.hh_a')::uuid) $$,
  '42501', 'not_a_household_member', 'add_copy refuses a household Carol does not belong to'
);
select throws_ok(
  $$ insert into public.custom_books (household_id, title) values (current_setting('test.hh_a')::uuid, 'Intrus') $$,
  '42501', null, 'Carol cannot insert a custom book into household A'
);
update public.copies set location = 'Chez Carol' where id = current_setting('test.copy_a')::uuid;
delete from public.copies where id = current_setting('test.custom_copy_a')::uuid;
select throws_ok(
  $$ insert into public.copies (id, household_id, ol_work_id, title_snapshot)
     values (current_setting('test.copy_a')::uuid, current_setting('test.hh_c')::uuid, 'OL1W', 'x')
     on conflict (id) do update set household_id = excluded.household_id $$,
  '42501', null, 'Carol cannot take over a copy of household A by upsert'
);
select throws_ok(
  $$ select public.set_read_status(current_setting('test.lea')::uuid, 'ol:OL45883W', 'read') $$,
  '42501', 'not_allowed', 'Carol cannot set the status of a managed profile of household A'
);
select throws_ok(
  $$ insert into public.reads (member_id, work_key, status) values (current_setting('test.alice_member')::uuid, 'ol:OL1W', 'read') $$,
  '42501', null, 'Carol cannot insert a read for a member of household A'
);
update public.reads set status = 'reading' where member_id = current_setting('test.alice_member')::uuid;
select throws_ok(
  $$ select public.create_managed_profile('Intrus', current_setting('test.hh_a')::uuid) $$,
  '42501', 'not_a_household_member', 'Carol cannot create a managed profile in household A'
);
select throws_ok(
  $$ select public.rename_household_member(current_setting('test.lea')::uuid, 'Intruse') $$,
  '42501', 'not_allowed', 'Carol cannot rename a profile of household A'
);
select throws_ok(
  $$ select public.delete_managed_profile(current_setting('test.lea')::uuid) $$,
  '42501', 'not_allowed', 'Carol cannot delete a profile of household A'
);
select throws_ok(
  $$ select public.set_active_household(current_setting('test.hh_a')::uuid) $$,
  '42501', 'not_a_household_member', 'Carol cannot switch to household A'
);
select throws_ok(
  $$ update public.profiles set active_household_id = current_setting('test.hh_a')::uuid where id = auth.uid() $$,
  '42501', null, 'Carol cannot point her profile at household A'
);
select throws_ok(
  $$ insert into public.scan_sessions (household_id) values (current_setting('test.hh_a')::uuid) $$,
  '42501', null, 'Carol cannot start a scan in household A'
);
select throws_ok(
  $$ select * from public.sync_library_claim() $$,
  '42501', null, 'users cannot claim the sync outbox'
);

-- Later-phase tables: no policy yet, so nothing is readable or writable.
select is_empty($$ select 1 from public.loans union all select 1 from public.invites union all select 1 from public.friendships $$,
  'loans, invites and friendships are not readable yet');
select throws_ok(
  $$ insert into public.friendships (user_a, user_b) values (auth.uid(), 'a0000000-0000-4000-8000-00000000000a') $$,
  '42501', null, 'friendships are not writable yet'
);
select pg_temp.logout();

-- Nothing Carol tried changed household A.
select is(
  (select location from public.copies where id = current_setting('test.copy_a')::uuid),
  null, 'Carol''s update did not touch the copy of household A'
);
select is(
  (select count(*)::int from public.copies where household_id = current_setting('test.hh_a')::uuid),
  2, 'Carol''s delete did not remove the copy of household A'
);
select is(
  (select status from public.reads where member_id = current_setting('test.alice_member')::uuid),
  'read', 'Carol''s update did not change Alice''s reading status'
);

-- ---------------------------------------------------------------------------------------------
-- Anonymous requests
-- ---------------------------------------------------------------------------------------------
set local role anon;
select throws_ok($$ select 1 from public.copies $$, '42501', null, 'anon cannot read copies');
select throws_ok($$ select public.add_copy(p_title => 'x', p_ol_work_id => 'OL1W') $$, '42501', null, 'anon cannot call add_copy');
reset role;

-- Bob, a member of household A, sees its scans.
select pg_temp.login('a0000000-0000-4000-8000-00000000000b');
select is((select count(*)::int from public.scan_items), 1, 'a household member sees the scans of the household');
select pg_temp.logout();

select * from finish();
rollback;
