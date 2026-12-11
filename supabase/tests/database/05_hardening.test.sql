-- Phase 1 hardening (security review): well-formed copies, server-owned columns, per-row library
-- documents and dead letters, account deletion, private reviews, custom book deletion, retries.
--   Household A: Alice (owner), Bob (member), Léa (managed profile).
--   Household C: Carol (owner, alone), deleted with her account.
begin;
create extension if not exists pgtap with schema extensions;
select plan(46);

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

delete from private.library_outbox;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a0000000-0000-4000-8000-00000000000a', 'alice@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000b', 'bob@example.com', '{"display_name": "Bob"}', 'authenticated', 'authenticated'),
  ('a0000000-0000-4000-8000-00000000000c', 'carol@example.com', '{"display_name": "Carol"}', 'authenticated', 'authenticated');

select set_config('test.hh_a', (select active_household_id::text from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_b', (select active_household_id::text from public.profiles where id = 'a0000000-0000-4000-8000-00000000000b'), true);
select set_config('test.hh_c', (select active_household_id::text from public.profiles where id = 'a0000000-0000-4000-8000-00000000000c'), true);
insert into public.household_members (household_id, user_id, display_name, role)
values (current_setting('test.hh_a')::uuid, 'a0000000-0000-4000-8000-00000000000b', 'Bob', 'member');
select set_config('test.alice', (select id::text from public.household_members where user_id = 'a0000000-0000-4000-8000-00000000000a'), true);
select set_config('test.bob', (select id::text from public.household_members where user_id = 'a0000000-0000-4000-8000-00000000000b' and household_id = current_setting('test.hh_a')::uuid), true);

select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select set_config('test.lea', (select (public.create_managed_profile('Léa')).id::text), true);
select set_config('test.copy', (select (public.add_copy(p_title => 'Le Petit Prince', p_authors => array['Antoine de Saint-Exupéry'], p_ol_work_id => 'OL45883W')).id::text), true);
select set_config('test.custom_copy', (select (public.add_copy(p_title => 'Carnet de famille')).id::text), true);
select set_config('test.custom_book', (select custom_book_id::text from public.copies where id = current_setting('test.custom_copy')::uuid), true);
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- 1a. Malformed copies and custom books are refused
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot, authors_snapshot)
     values (current_setting('test.hh_a')::uuid, 'OL1W', 'x', '{NULL}') $$,
  '23514', null, 'a null author is refused'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot, authors_snapshot)
     values (current_setting('test.hh_a')::uuid, 'OL1W', 'x', '{{a,b},{c,d}}') $$,
  '23514', null, 'a two-dimensional authors array is refused'
);
select throws_ok(
  $$ select public.add_copy(p_title => 'x', p_ol_work_id => 'OL1W', p_authors => array[null]::text[]) $$,
  '23514', null, 'add_copy refuses a null author too'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot, authors_snapshot)
     values (current_setting('test.hh_a')::uuid, 'OL1W', 'x', array_fill('a'::text, array[51])) $$,
  '23514', null, 'more than 50 authors are refused'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot, cover_url_snapshot)
     values (current_setting('test.hh_a')::uuid, 'OL1W', 'x', 'https://' || repeat('a', 2049)) $$,
  '23514', null, 'an oversized cover URL is refused'
);
select throws_ok(
  $$ insert into public.custom_books (household_id, title, authors)
     values (current_setting('test.hh_a')::uuid, 'x', '{NULL}') $$,
  '23514', null, 'a custom book with a null author is refused'
);

-- Server-owned columns.
select throws_ok(
  $$ insert into public.copies (id, household_id, ol_work_id, title_snapshot)
     values ('11111111-1111-1111-1111-111111111111', current_setting('test.hh_a')::uuid, 'OL1W', 'x') $$,
  '42501', null, 'a user cannot choose the id of a copy'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot, created_at)
     values (current_setting('test.hh_a')::uuid, 'OL1W', 'x', 'infinity') $$,
  '42501', null, 'a user cannot set created_at of a copy'
);
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot, created_by)
     values (current_setting('test.hh_a')::uuid, 'OL1W', 'x', 'a0000000-0000-4000-8000-00000000000b') $$,
  '42501', null, 'a user cannot set created_by of a copy'
);
select throws_ok(
  $$ update public.copies set created_at = 'infinity' where id = current_setting('test.copy')::uuid $$,
  '42501', null, 'a user cannot update created_at of a copy'
);
select throws_ok(
  $$ insert into public.custom_books (id, household_id, title)
     values ('11111111-1111-1111-1111-111111111111', current_setting('test.hh_a')::uuid, 'x') $$,
  '42501', null, 'a user cannot choose the id of a custom book'
);
select throws_ok(
  $$ update public.households set created_by = 'a0000000-0000-4000-8000-00000000000b' where id = current_setting('test.hh_a')::uuid $$,
  '42501', null, 'an owner cannot rewrite created_by of a household'
);
select throws_ok(
  $$ update public.profiles set created_at = now() - interval '1 year' where id = auth.uid() $$,
  '42501', null, 'a user cannot rewrite created_at of their profile'
);
select lives_ok(
  $$ update public.copies set location = 'Bureau' where id = current_setting('test.copy')::uuid;
     update public.households set name = 'Chez Alice' where id = current_setting('test.hh_a')::uuid;
     insert into public.copies (household_id, ol_work_id, title_snapshot, authors_snapshot)
     values (current_setting('test.hh_a')::uuid, 'OL2W', 'Direct', array['A', 'B']) $$,
  'the columns the app writes stay writable'
);
insert into public.scan_sessions (household_id, created_by, created_at)
values (current_setting('test.hh_a')::uuid, 'a0000000-0000-4000-8000-00000000000b', '2000-01-01');
select pg_temp.logout();
select results_eq(
  $$ select created_by, created_at > now() - interval '1 minute' from public.scan_sessions
     where household_id = current_setting('test.hh_a')::uuid $$,
  $$ values ('a0000000-0000-4000-8000-00000000000a'::uuid, true) $$,
  'created_by and created_at of a scan session are set by the server'
);

-- ---------------------------------------------------------------------------------------------
-- 1b. A copy whose document cannot be built does not fail the others; dead letters
-- ---------------------------------------------------------------------------------------------
-- Simulate a row written before the constraints (rolled back with the test).
alter table public.copies drop constraint copies_timestamps_finite;
insert into public.copies (id, household_id, ol_work_id, title_snapshot, created_at)
values ('33333333-3333-3333-3333-333333333333', current_setting('test.hh_a')::uuid, 'OL3W', 'Poison', 'infinity');

select results_eq(
  $$ select d ->> 'id' from public.library_documents(array[
       '33333333-3333-3333-3333-333333333333'::uuid, current_setting('test.copy')::uuid]) d $$,
  $$ values (current_setting('test.copy')) $$,
  'library_documents leaves out a copy whose document cannot be built'
);
select results_eq(
  $$ select copy_id::text, document is null, error like 'build_failed:%' from public.sync_library_documents(array[
       '33333333-3333-3333-3333-333333333333'::uuid, current_setting('test.copy')::uuid,
       gen_random_uuid()]) order by 1 $$,
  $$ select * from (values ('33333333-3333-3333-3333-333333333333', true, true),
            (current_setting('test.copy'), false, null::boolean)) v order by 1 $$,
  'sync_library_documents reports the build error per copy, and nothing for a missing copy'
);

delete from private.library_outbox;
insert into private.library_outbox (copy_id, household_id) values
  ('33333333-3333-3333-3333-333333333333', current_setting('test.hh_a')::uuid),
  ('33333333-3333-3333-3333-333333333333', current_setting('test.hh_a')::uuid),
  (current_setting('test.copy')::uuid, current_setting('test.hh_a')::uuid);
select set_config('test.claim', (select claim_id::text from public.sync_library_claim(10, 60)), true);
select is(
  public.sync_library_dead_letter(current_setting('test.claim')::uuid,
    '[{"copy_id": "33333333-3333-3333-3333-333333333333", "reason": "build_failed:22003"}]'::jsonb),
  1, 'dead_letter moves the copy out of the claim'
);
select results_eq(
  $$ select copy_id::text, household_id::text, reason from private.library_outbox_dead
     where copy_id = '33333333-3333-3333-3333-333333333333' $$,
  $$ values ('33333333-3333-3333-3333-333333333333', current_setting('test.hh_a'), 'build_failed:22003') $$,
  'the dead letter keeps the copy, its household and the reason'
);
select is(public.sync_library_ack(current_setting('test.claim')::uuid), 1, 'the healthy copy is acknowledged');
select is(public.sync_library_pending(null), 0, 'nothing is left in the outbox');
select is(
  public.sync_library_dead_letter(gen_random_uuid(), '[{"copy_id": "33333333-3333-3333-3333-333333333333"}]'::jsonb),
  0, 'dead_letter only takes rows of the given claim'
);
delete from public.copies where id = '33333333-3333-3333-3333-333333333333';
alter table public.copies add constraint copies_timestamps_finite check (isfinite(created_at) and isfinite(updated_at));

select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select throws_ok(
  $$ select public.sync_library_dead_letter(gen_random_uuid(), '[]'::jsonb) $$,
  '42501', null, 'users cannot dead-letter outbox rows'
);
select throws_ok(
  $$ select * from public.sync_library_documents(array[current_setting('test.copy')::uuid]) $$,
  '42501', null, 'users cannot call sync_library_documents'
);
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- 6. Statuses and reviews cannot be moved to another member or work
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select public.set_read_status(current_setting('test.alice')::uuid, 'ol:OL45883W', 'reading');
select throws_ok(
  $$ update public.reads set member_id = current_setting('test.lea')::uuid
     where member_id = current_setting('test.alice')::uuid $$,
  '42501', null, 'a read cannot be moved to another member'
);
select throws_ok(
  $$ update public.reads set work_key = 'ol:OL1W' where member_id = current_setting('test.alice')::uuid $$,
  '42501', null, 'a read cannot be moved to another work'
);
insert into public.reviews (member_id, work_key, rating, visibility)
values (current_setting('test.alice')::uuid, 'ol:OL45883W', 1, 'private');
select throws_ok(
  $$ update public.reviews set member_id = current_setting('test.lea')::uuid
     where member_id = current_setting('test.alice')::uuid $$,
  '42501', null, 'a review cannot be moved to another member'
);
select is(
  (public.set_read_status(current_setting('test.alice')::uuid, 'ol:OL45883W', 'read')).status,
  'read', 'set_read_status still updates an existing status'
);

-- ---------------------------------------------------------------------------------------------
-- 7. Private reviews
-- ---------------------------------------------------------------------------------------------
insert into public.reviews (member_id, work_key, rating, visibility)
values (current_setting('test.lea')::uuid, 'ol:OL45883W', 2, 'private');
select pg_temp.logout();
select pg_temp.login('a0000000-0000-4000-8000-00000000000b');
insert into public.reviews (member_id, work_key, rating, visibility)
values (current_setting('test.bob')::uuid, 'ol:OL45883W', 5, 'friends');
select results_eq(
  $$ select member_id::text from public.reviews order by member_id $$,
  $$ select unnest(array[current_setting('test.bob'), current_setting('test.lea')]) order by 1 $$,
  'Bob sees his review and the managed profile''s private review, not Alice''s private one'
);
select pg_temp.logout();
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select is(
  (select count(*)::int from public.reviews where member_id = current_setting('test.alice')::uuid),
  1, 'Alice sees her own private review'
);
select pg_temp.logout();
select is(
  (select (d ->> 'rating_avg')::numeric from public.library_documents(array[current_setting('test.copy')::uuid]) d),
  5.00, 'private reviews do not count in rating_avg'
);
select is(
  (select array_agg(visibility order by visibility) from public.reviews where work_key = 'ol:OL45883W'),
  array['friends', 'private', 'private'], 'the review visibilities are unchanged'
);

-- ---------------------------------------------------------------------------------------------
-- 8. Custom book deletion, active household
-- ---------------------------------------------------------------------------------------------
select set_config('test.custom_key', 'custom:' || current_setting('test.custom_book'), true);
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select public.set_read_status(current_setting('test.alice')::uuid, current_setting('test.custom_key'), 'read');
select public.set_read_status(current_setting('test.lea')::uuid, current_setting('test.custom_key'), 'to_read');
insert into public.reviews (member_id, work_key, comment) values (current_setting('test.alice')::uuid, current_setting('test.custom_key'), 'Souvenirs');
delete from public.copies where id = current_setting('test.custom_copy')::uuid;
delete from public.custom_books where id = current_setting('test.custom_book')::uuid;
select pg_temp.logout();
select is(
  (select count(*)::int from public.reads where work_key = current_setting('test.custom_key'))
  + (select count(*)::int from public.reviews where work_key = current_setting('test.custom_key')),
  0, 'deleting a custom book deletes the statuses and reviews of its work'
);
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select throws_ok(
  $$ select public.set_active_household(null) $$,
  '22023', 'household_id_required', 'set_active_household refuses null'
);
select pg_temp.logout();
select isnt(
  (select active_household_id from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'),
  null, 'the active household is kept'
);

-- ---------------------------------------------------------------------------------------------
-- 2. Account deletion
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('a0000000-0000-4000-8000-00000000000c');
select set_config('test.carol_copy', (select (public.add_copy(p_title => 'Le Livre de Carol', p_ol_work_id => 'OL45883W')).id::text), true);
select set_config('test.carol_custom_copy', (select (public.add_copy(p_title => 'Le Carnet de Carol')).id::text), true);
select public.create_managed_profile('Enfant de Carol');
select pg_temp.logout();
delete from private.library_outbox;

delete from auth.users where id = 'a0000000-0000-4000-8000-00000000000c';
select is_empty(
  $$ select 1 from public.households where id = current_setting('test.hh_c')::uuid
     union all select 1 from public.household_members where household_id = current_setting('test.hh_c')::uuid
     union all select 1 from public.copies where household_id = current_setting('test.hh_c')::uuid
     union all select 1 from public.custom_books where household_id = current_setting('test.hh_c')::uuid $$,
  'deleting the last account of a household deletes the household, its profiles, copies and custom books'
);
select results_eq(
  $$ select distinct copy_id, household_id from private.library_outbox order by copy_id $$,
  $$ select c, current_setting('test.hh_c')::uuid from unnest(array[
       current_setting('test.carol_copy')::uuid, current_setting('test.carol_custom_copy')::uuid]) c order by c $$,
  'the deleted copies are enqueued, so the drain removes their documents'
);
select is_empty(
  $$ select public.library_documents(array[current_setting('test.carol_copy')::uuid]) $$,
  'the deleted copies have no document (the drain deletes them from the index)'
);

delete from auth.users where id = 'a0000000-0000-4000-8000-00000000000b';
select isnt_empty(
  $$ select 1 from public.copies where household_id = current_setting('test.hh_a')::uuid $$,
  'a household keeps its library while a member with an account remains'
);
select is_empty(
  $$ select 1 from public.households where id = current_setting('test.hh_b')::uuid $$,
  'the deleted account''s own household is gone'
);
delete from public.household_members where id = current_setting('test.lea')::uuid;
select isnt_empty(
  $$ select 1 from public.households where id = current_setting('test.hh_a')::uuid $$,
  'deleting a managed profile keeps the household'
);

-- ---------------------------------------------------------------------------------------------
-- 5. Retry job
-- ---------------------------------------------------------------------------------------------
select ok(
  not exists (select 1 from pg_available_extensions where name = 'pg_cron')
  or exists (select 1 from cron.job where jobname = 'exlibris_library_sync_retry'
             and schedule = '* * * * *' and command like '%private.wake_library_sync_if_pending()%'),
  'a pg_cron job wakes the drain every minute (when pg_cron is available)'
);
delete from private.library_outbox;
select is(private.wake_library_sync_if_pending(), false, 'the retry job does nothing when the outbox is empty');
insert into private.library_outbox (copy_id, household_id, claim_id, claimed_until)
values (current_setting('test.copy')::uuid, current_setting('test.hh_a')::uuid, gen_random_uuid(), now() + interval '1 minute');
select is(private.wake_library_sync_if_pending(), false, 'nor while the rows are held by a live lease');
update private.library_outbox set claimed_until = now() - interval '1 second';
select set_config('test.requests_before', (select count(*)::text from net.http_request_queue), true);
select is(private.wake_library_sync_if_pending(), true, 'it wakes the drain when rows are claimable');
select is(
  (select count(*)::int - current_setting('test.requests_before')::int from net.http_request_queue), 1,
  'the wake-up posts to sync-library'
);

select * from finish();
rollback;
