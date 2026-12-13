-- Reading lists: the household reads and writes its lists, nobody else sees them; books are
-- added by RPC and have no order of their own; a custom book linked to the catalogue stays in lists.
begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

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
  ('b5000000-0000-4000-8000-00000000000a', 'alice-lists@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('b5000000-0000-4000-8000-00000000000b', 'bob-lists@example.com', '{"display_name": "Bob"}', 'authenticated', 'authenticated'),
  ('b5000000-0000-4000-8000-00000000000c', 'carol-lists@example.com', '{"display_name": "Carol"}', 'authenticated', 'authenticated');
select set_config('test.hh_a',
  (select active_household_id::text from public.profiles where id = 'b5000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_c',
  (select active_household_id::text from public.profiles where id = 'b5000000-0000-4000-8000-00000000000c'), true);
insert into public.household_members (household_id, user_id, display_name, role)
values (current_setting('test.hh_a')::uuid, 'b5000000-0000-4000-8000-00000000000b', 'Bob', 'member');

-- ---------------------------------------------------------------------------------------------
-- Alice makes a list
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b5000000-0000-4000-8000-00000000000a');
insert into public.reading_lists (household_id, name, description)
values (current_setting('test.hh_a')::uuid, 'Club de lecture', 'Les choix de l''année');
select set_config('test.list',
  (select id::text from public.reading_lists where name = 'Club de lecture'), true);
select is(
  public.add_reading_list_items(current_setting('test.list')::uuid, jsonb_build_array(
    jsonb_build_object('work_key', 'ol:OL1W', 'title', 'Premier', 'authors', jsonb_build_array('Ada Auteur')),
    jsonb_build_object('work_key', 'ol:BNF0123456789abcdefW', 'title', 'Deuxième', 'cover_url', 'https://covers.openlibrary.org/b/id/1-M.jpg'),
    jsonb_build_object('work_key', 'ol:OL1W', 'title', 'Premier encore'))),
  2, 'two books are appended, a repeated one once');
select results_eq(
  $$ select work_key, title_snapshot from public.reading_list_items
     where list_id = current_setting('test.list')::uuid order by work_key $$,
  $$ values ('ol:BNF0123456789abcdefW', 'Deuxième'), ('ol:OL1W', 'Premier') $$,
  'the first title of a repeated book is kept');
select is(
  public.add_reading_list_items(current_setting('test.list')::uuid, jsonb_build_array(
    jsonb_build_object('work_key', 'ol:OL3W', 'title', 'Troisième'),
    jsonb_build_object('work_key', 'ol:OL1W', 'title', 'Premier'))),
  1, 'a book already in the list is not added again');
select throws_ok(
  $$ update public.reading_list_items set added_at = now() - interval '1 day'
     where list_id = current_setting('test.list')::uuid and work_key = 'ol:OL3W' $$,
  '42501', null, 'a book keeps the date it was added');
select throws_ok(
  $$ select public.add_reading_list_items(current_setting('test.list')::uuid,
       '[{"work_key": "OL4W", "title": "x"}]'::jsonb) $$,
  '22023', 'invalid_work_key', 'a work key is checked');
select throws_ok(
  $$ select public.add_reading_list_items(current_setting('test.list')::uuid,
       '[{"work_key": "ol:OL4W", "title": "  "}]'::jsonb) $$,
  '22023', 'invalid_reading_list_items', 'a book needs a title');
select throws_ok(
  $$ select public.add_reading_list_items(current_setting('test.list')::uuid, '{}'::jsonb) $$,
  '22023', 'invalid_reading_list_items', 'the books come as an array');

-- A list has no order to set: the app sorts it A to Z or by date added.
select hasnt_function('public', 'reorder_reading_list', 'a list cannot be reordered by hand');

-- Column privileges.
select throws_ok(
  $$ update public.reading_lists set household_id = current_setting('test.hh_c')::uuid
     where id = current_setting('test.list')::uuid $$,
  '42501', null, 'a list never moves to another household');
select throws_ok(
  $$ update public.reading_list_items set work_key = 'ol:OL9W'
     where list_id = current_setting('test.list')::uuid and work_key = 'ol:OL3W' $$,
  '42501', null, 'an item never changes work');
select throws_ok(
  $$ insert into public.reading_lists (household_id, name)
     values (current_setting('test.hh_c')::uuid, 'Chez Carol') $$,
  '42501', null, 'nor is a list made in another household');
select throws_ok(
  $$ insert into public.reading_lists (household_id, name)
     values (current_setting('test.hh_a')::uuid, '   ') $$,
  '23514', null, 'a list needs a name');
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- Bob, of the same household, shares it
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b5000000-0000-4000-8000-00000000000b');
select is((select name from public.reading_lists where id = current_setting('test.list')::uuid),
  'Club de lecture', 'another member sees the list');
select is((select count(*)::int from public.reading_list_items where list_id = current_setting('test.list')::uuid),
  3, 'and its books');
update public.reading_lists set name = 'Club du jeudi' where id = current_setting('test.list')::uuid;
select is((select name from public.reading_lists where id = current_setting('test.list')::uuid),
  'Club du jeudi', 'and renames it');
delete from public.reading_list_items
where list_id = current_setting('test.list')::uuid and work_key = 'ol:OL1W';
select is((select count(*)::int from public.reading_list_items where list_id = current_setting('test.list')::uuid),
  2, 'and removes a book');
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- Carol, of another household, sees nothing and changes nothing
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b5000000-0000-4000-8000-00000000000c');
select is_empty($$ select 1 from public.reading_lists $$, 'Carol sees no list');
select is_empty($$ select 1 from public.reading_list_items $$, 'nor any book of a list');
select throws_ok(
  $$ select public.add_reading_list_items(current_setting('test.list')::uuid,
       '[{"work_key": "ol:OL5W", "title": "Intrus"}]'::jsonb) $$,
  'PT404', 'reading_list_not_found', 'nor adds to it');
select throws_ok(
  $$ insert into public.reading_list_items (list_id, work_key, title_snapshot)
     values (current_setting('test.list')::uuid, 'ol:OL6W', 'Intrus') $$,
  '42501', null, 'nor writes to it directly');
delete from public.reading_lists where id = current_setting('test.list')::uuid;
select pg_temp.logout();
select is((select count(*)::int from public.reading_lists where id = current_setting('test.list')::uuid),
  1, 'nor deletes it');

-- ---------------------------------------------------------------------------------------------
-- A custom book in a list, then linked to the catalogue
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b5000000-0000-4000-8000-00000000000a');
select set_config('test.custom_copy',
  (select id::text from public.add_copy(p_title => 'Un livre rare', p_isbn => '9782070360024')), true);
select set_config('test.custom_key',
  (select work_key from public.copies where id = current_setting('test.custom_copy')::uuid), true);
select is(
  public.add_reading_list_items(current_setting('test.list')::uuid, jsonb_build_array(
    jsonb_build_object('work_key', current_setting('test.custom_key'), 'title', 'Un livre rare'))),
  1, 'a custom book goes in a list');
select pg_temp.logout();

set local role service_role;
select public.catalogue_link_copy(current_setting('test.custom_copy')::uuid, 'OL9W', 'OL9M', '9782070360024',
  'Un livre rare', array['Ada Auteur'], 'https://covers.openlibrary.org/b/id/9-M.jpg');
reset role;
select is(
  (select title_snapshot || ' / ' || array_to_string(authors_snapshot, ', ') from public.reading_list_items
   where list_id = current_setting('test.list')::uuid and work_key = 'ol:OL9W'),
  'Un livre rare / Ada Auteur', 'once linked to the catalogue, the list holds the catalogue work');
select is(
  (select count(*)::int from public.reading_list_items
   where list_id = current_setting('test.list')::uuid and work_key = current_setting('test.custom_key')),
  0, 'and no longer the custom book');

-- ---------------------------------------------------------------------------------------------
-- The household goes, its lists with it
-- ---------------------------------------------------------------------------------------------
delete from public.households where id = current_setting('test.hh_a')::uuid;
select is((select count(*)::int from public.reading_list_items where list_id = current_setting('test.list')::uuid),
  0, 'a deleted household takes its lists along');

select * from finish();
rollback;
