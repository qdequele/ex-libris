-- Wishlist: one per library, kept by its members, read by the friends who see the library, and
-- emptied of a book once the library has it. Read statuses set on many books at once.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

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

-- Alice, her friend Dan, and Erin, a stranger.
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('b6000000-0000-4000-8000-00000000000a', 'alice-wish@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('b6000000-0000-4000-8000-00000000000d', 'dan-wish@example.com', '{"display_name": "Dan"}', 'authenticated', 'authenticated'),
  ('b6000000-0000-4000-8000-00000000000e', 'erin-wish@example.com', '{"display_name": "Erin"}', 'authenticated', 'authenticated');
insert into public.friendships (user_a, user_b, status) values
  ('b6000000-0000-4000-8000-00000000000a', 'b6000000-0000-4000-8000-00000000000d', 'accepted');
select set_config('test.hh_a',
  (select active_household_id::text from public.profiles where id = 'b6000000-0000-4000-8000-00000000000a'), true);
select set_config('test.member_a',
  (select id::text from public.household_members where user_id = 'b6000000-0000-4000-8000-00000000000a'), true);

-- ---------------------------------------------------------------------------------------------
-- Alice's wishlist
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b6000000-0000-4000-8000-00000000000a');
select set_config('test.wish', public.ensure_wishlist(current_setting('test.hh_a')::uuid)::text, true);
select is(public.ensure_wishlist(current_setting('test.hh_a')::uuid)::text, current_setting('test.wish'),
  'the library has one wishlist, created on first use');
select is((select kind || ' ' || name from public.reading_lists where id = current_setting('test.wish')::uuid),
  'wishlist Envies', 'it is a list of kind wishlist');
select throws_ok(
  $$ insert into public.reading_lists (household_id, name, kind)
     values (current_setting('test.hh_a')::uuid, 'Autre', 'wishlist') $$,
  '42501', null, 'kind is not writable by the app');

delete from public.reading_lists where id = current_setting('test.wish')::uuid;
update public.reading_lists set name = 'Renommée' where id = current_setting('test.wish')::uuid;
select is((select name from public.reading_lists where id = current_setting('test.wish')::uuid),
  'Envies', 'the wishlist can be neither deleted nor renamed');

insert into public.reading_lists (household_id, name) values (current_setting('test.hh_a')::uuid, 'Club');
delete from public.reading_lists where name = 'Club';
select is((select count(*)::int from public.reading_lists where name = 'Club'), 0,
  'an ordinary list can still be deleted');

select is(
  public.add_reading_list_items(current_setting('test.wish')::uuid, jsonb_build_array(
    jsonb_build_object('work_key', 'ol:OL1W', 'title', 'Premier', 'authors', jsonb_build_array('Ada')),
    jsonb_build_object('work_key', 'ol:OL2W', 'title', 'Deuxième', 'cover_url', 'https://covers.openlibrary.org/b/id/2-M.jpg'))),
  2, 'books go into the wishlist like into any list');
select pg_temp.logout();
-- "Deuxième" was wished for a day earlier.
update public.reading_list_items set added_at = now() - interval '1 day'
where list_id = current_setting('test.wish')::uuid and work_key = 'ol:OL2W';

-- ---------------------------------------------------------------------------------------------
-- Dan, a friend, reads it; Erin does not
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b6000000-0000-4000-8000-00000000000d');
select is(
  (select jsonb_path_query_array(public.friend_wishlist(current_setting('test.hh_a')::uuid), '$.items[*].title')),
  '["Premier", "Deuxième"]'::jsonb, 'a friend reads the wishlist, the latest wish first');
select is(
  public.friend_wishlist(current_setting('test.hh_a')::uuid) #>> '{items,1,cover_url}',
  'https://covers.openlibrary.org/b/id/2-M.jpg', 'with the covers');
select is(
  (select (l ->> 'wishlist_count')::int
   from jsonb_array_elements(public.friend_libraries('b6000000-0000-4000-8000-00000000000a')) as l),
  2, 'the friend''s library says how many books the wishlist holds');
select is((select count(*)::int from public.reading_lists), 0, 'the lists themselves stay private');
select is((select count(*)::int from public.reading_list_items), 0, 'and their books too');
select throws_ok(
  $$ select public.ensure_wishlist(current_setting('test.hh_a')::uuid) $$,
  '42501', null, 'a friend cannot create the wishlist of another library');
select pg_temp.logout();

select pg_temp.login('b6000000-0000-4000-8000-00000000000e');
select throws_ok(
  $$ select public.friend_wishlist(current_setting('test.hh_a')::uuid) $$,
  'PT404', 'reading_list_not_found', 'a stranger does not see the wishlist');
select pg_temp.logout();

update public.households set friends_visibility = 'private' where id = current_setting('test.hh_a')::uuid;
select pg_temp.login('b6000000-0000-4000-8000-00000000000d');
select throws_ok(
  $$ select public.friend_wishlist(current_setting('test.hh_a')::uuid) $$,
  'PT404', 'reading_list_not_found', 'a library hidden from friends hides its wishlist');
select pg_temp.logout();
update public.households set friends_visibility = 'friends' where id = current_setting('test.hh_a')::uuid;

-- ---------------------------------------------------------------------------------------------
-- A book the library gets leaves the wishlist
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b6000000-0000-4000-8000-00000000000a');
insert into public.copies (household_id, ol_work_id, title_snapshot)
values (current_setting('test.hh_a')::uuid, 'OL1W', 'Premier');
select results_eq(
  $$ select work_key from public.reading_list_items where list_id = current_setting('test.wish')::uuid $$,
  $$ values ('ol:OL2W') $$, 'the book now on the shelves left the wishlist');

-- ---------------------------------------------------------------------------------------------
-- Read statuses of many books
-- ---------------------------------------------------------------------------------------------
select is(
  public.set_read_status_many(current_setting('test.member_a')::uuid,
    array['ol:OL5W', 'ol:OL6W', 'ol:OL5W'], 'read'),
  2, 'each book once');
select is(
  (select count(*)::int from public.reads
   where member_id = current_setting('test.member_a')::uuid and status = 'read' and finished_at = current_date),
  2, 'both are read today');
update public.reads set finished_at = date '2026-01-02'
where member_id = current_setting('test.member_a')::uuid and work_key = 'ol:OL5W';
select public.set_read_status_many(current_setting('test.member_a')::uuid, array['ol:OL5W'], 'read');
select is(
  (select finished_at from public.reads where member_id = current_setting('test.member_a')::uuid and work_key = 'ol:OL5W'),
  date '2026-01-02', 'a book already read keeps its date');
select public.set_read_status_many(current_setting('test.member_a')::uuid, array['ol:OL5W', 'ol:OL6W'], 'reading');
select is(
  (select count(*)::int from public.reads
   where member_id = current_setting('test.member_a')::uuid and status = 'reading' and finished_at is null),
  2, 'in progress, without a date');
select public.set_read_status_many(current_setting('test.member_a')::uuid, array['ol:OL5W', 'ol:OL6W'], null);
select is(
  (select count(*)::int from public.reads where member_id = current_setting('test.member_a')::uuid),
  0, 'no status clears them');
select throws_ok(
  $$ select public.set_read_status_many(current_setting('test.member_a')::uuid, array['ol:OL5W', 'nope'], 'read') $$,
  '22023', 'invalid_work_key', 'every work key is checked');
select throws_ok(
  $$ select public.set_read_status_many(current_setting('test.member_a')::uuid, array[]::text[], 'read') $$,
  '22023', 'invalid_work_keys', 'at least one book');
select throws_ok(
  $$ select public.set_read_status_many(current_setting('test.member_a')::uuid, array['ol:OL5W'], 'lost') $$,
  '22023', 'invalid_status', 'a known status');
select pg_temp.logout();

select pg_temp.login('b6000000-0000-4000-8000-00000000000e');
select throws_ok(
  $$ select public.set_read_status_many(current_setting('test.member_a')::uuid, array['ol:OL5W'], 'read') $$,
  '42501', 'not_allowed', 'only for a profile one may write for');
select pg_temp.logout();

select * from finish();
rollback;
