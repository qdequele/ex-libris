-- Phase 3 security review, Storage: visuals readable through a custom book or a borrowed copy
-- only under the right library's folder; no foreign storage path written by the API roles.
--   Vic (library V, the victim), Eve (library E), Ezra (library Z, Eve's friend, borrows from her).
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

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

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('e2000000-0000-4000-8000-00000000000a', 'vic-fix@example.com', '{"display_name": "Vic"}', 'authenticated', 'authenticated'),
  ('e2000000-0000-4000-8000-00000000000b', 'eve-fix@example.com', '{"display_name": "Eve"}', 'authenticated', 'authenticated'),
  ('e2000000-0000-4000-8000-00000000000c', 'ezra-fix@example.com', '{"display_name": "Ezra"}', 'authenticated', 'authenticated');
select set_config('test.hh_v', (select active_household_id::text from public.profiles where id = 'e2000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_e', (select active_household_id::text from public.profiles where id = 'e2000000-0000-4000-8000-00000000000b'), true);
select set_config('test.hh_z', (select active_household_id::text from public.profiles where id = 'e2000000-0000-4000-8000-00000000000c'), true);
insert into public.friendships (user_a, user_b, status)
values ('e2000000-0000-4000-8000-00000000000b', 'e2000000-0000-4000-8000-00000000000c', 'accepted');
insert into storage.objects (bucket_id, name) values
  ('covers', current_setting('test.hh_v') || '/secret.jpg'),
  ('covers', current_setting('test.hh_e') || '/lent.jpg'),
  ('covers', current_setting('test.hh_e') || '/gift.jpg');

-- ---------------------------------------------------------------------------------------------
-- Writes
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('e2000000-0000-4000-8000-00000000000b');
select throws_ok(
  format($$ insert into public.custom_books (household_id, title, cover_path) values (%L, 'Faux', %L) $$,
    current_setting('test.hh_e'), current_setting('test.hh_v') || '/secret.jpg'),
  '22023', 'invalid_storage_path', 'a custom book cannot point to another library''s folder');
select throws_ok(
  format($$ select public.add_copy(p_title => 'Faux', p_cover_url => %L) $$, current_setting('test.hh_v') || '/secret.jpg'),
  '22023', 'invalid_storage_path', 'nor add_copy(p_cover_url) with a storage path');
select set_config('test.c_lent', (select (public.add_copy(p_title => 'Prêté', p_cover_url => current_setting('test.hh_e') || '/lent.jpg')).id::text), true);
select set_config('test.c_url', (select (public.add_copy(p_title => 'Catalogue', p_cover_url => 'https://covers.openlibrary.org/b/id/1-M.jpg')).id::text), true);
select ok(current_setting('test.c_lent') <> '' and current_setting('test.c_url') <> '', 'its own folder and URLs are accepted');
select throws_ok(
  format($$ update public.copies set cover_url_snapshot = %L where id = %L $$, current_setting('test.hh_v') || '/secret.jpg', current_setting('test.c_url')),
  '22023', 'invalid_storage_path', 'a copy''s cover cannot point to another library''s folder');
select throws_ok(
  format($$ update public.custom_books set spine_crop_path = %L where household_id = %L $$, current_setting('test.hh_v') || '/secret.jpg', current_setting('test.hh_e')),
  '22023', 'invalid_storage_path', 'nor a custom book updated afterwards');

-- ---------------------------------------------------------------------------------------------
-- Reads through a forged custom book (written before the fix, or by a server bug)
-- ---------------------------------------------------------------------------------------------
select pg_temp.logout();
insert into public.custom_books (household_id, title, cover_path)
values (current_setting('test.hh_e')::uuid, 'Faux', current_setting('test.hh_v') || '/secret.jpg');
select pg_temp.login('e2000000-0000-4000-8000-00000000000b');
select is_empty(
  format($$ select 1 from storage.objects where name = %L $$, current_setting('test.hh_v') || '/secret.jpg'),
  'a custom book of my library does not open another library''s folder');

-- ---------------------------------------------------------------------------------------------
-- Borrower branch
-- ---------------------------------------------------------------------------------------------
select set_config('test.l1', (select public.lend_copy(current_setting('test.c_lent')::uuid, 'loan', 'e2000000-0000-4000-8000-00000000000c')->'loan'->>'id'), true);
select set_config('test.l2', (select public.lend_copy(current_setting('test.c_url')::uuid, 'loan', 'e2000000-0000-4000-8000-00000000000c')->'loan'->>'id'), true);
select pg_temp.logout();
-- The lender's copy points to the victim's folder (forged as above).
update public.copies set cover_url_snapshot = current_setting('test.hh_v') || '/secret.jpg' where id = current_setting('test.c_url')::uuid;
select pg_temp.login('e2000000-0000-4000-8000-00000000000c');
select public.respond_to_loan(current_setting('test.l1')::uuid, true);
select public.respond_to_loan(current_setting('test.l2')::uuid, true);
select is(
  (select count(*) from storage.objects where name = current_setting('test.hh_e') || '/lent.jpg'), 1::bigint,
  'the borrower reads the cover of a borrowed copy in the lending library''s folder');
select is_empty(
  format($$ select 1 from storage.objects where name = %L $$, current_setting('test.hh_v') || '/secret.jpg'),
  'but not a path the lender pointed at another library''s folder');

-- ---------------------------------------------------------------------------------------------
-- Gift: the recipient keeps reading the custom book's visuals in the giver's folder
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('e2000000-0000-4000-8000-00000000000b');
select set_config('test.c_gift', (select (public.add_copy(p_title => 'Offert', p_cover_url => current_setting('test.hh_e') || '/gift.jpg')).id::text), true);
select set_config('test.g', (select public.lend_copy(current_setting('test.c_gift')::uuid, 'gift', 'e2000000-0000-4000-8000-00000000000c')->'loan'->>'id'), true);
select pg_temp.login('e2000000-0000-4000-8000-00000000000c');
select public.respond_to_loan(current_setting('test.g')::uuid, true);
select is(
  (select count(*) from storage.objects where name = current_setting('test.hh_e') || '/gift.jpg'), 1::bigint,
  'the gift recipient reads the custom book''s cover in the giver''s folder');
select is(
  (select b.origin_household_id::text from public.custom_books b join public.copies c on c.custom_book_id = b.id where c.id = current_setting('test.c_gift')::uuid),
  current_setting('test.hh_e'), 'the copied custom book records its origin library');
select throws_ok(
  format($$ update public.custom_books set origin_household_id = %L where household_id = %L $$, current_setting('test.hh_v'), current_setting('test.hh_z')),
  '42501', null, 'the origin library is server-owned');
select pg_temp.login('e2000000-0000-4000-8000-00000000000a');
select is(
  (select count(*) from storage.objects where name = current_setting('test.hh_v') || '/secret.jpg'), 1::bigint,
  'the victim still reads her own file');

select * from finish();
rollback;
