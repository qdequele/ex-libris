-- Catalogue refresh: covers found later, custom books linked to the catalogue (by ISBN right away,
-- by title and author after a member says yes).
begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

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
  ('b3000000-0000-4000-8000-00000000000a', 'alice-refresh@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('b3000000-0000-4000-8000-00000000000c', 'carol-refresh@example.com', '{"display_name": "Carol"}', 'authenticated', 'authenticated');
select set_config('test.hh_a',
  (select active_household_id::text from public.profiles where id = 'b3000000-0000-4000-8000-00000000000a'), true);
select set_config('test.member_a',
  (select m.id::text from public.household_members m
   where m.user_id = 'b3000000-0000-4000-8000-00000000000a'
     and m.household_id = current_setting('test.hh_a')::uuid), true);

-- Alice's library: a catalogue copy without cover, a custom book with an ISBN (two copies), a
-- custom book without ISBN, with her own cover photo.
select pg_temp.login('b3000000-0000-4000-8000-00000000000a');
select set_config('test.no_cover',
  (select id::text from public.add_copy(p_title => 'Germinal', p_authors => array['Émile Zola'],
     p_ol_work_id => 'OL1W', p_ol_edition_id => 'OL1M')), true);
select set_config('test.isbn_copy',
  (select id::text from public.add_copy(p_title => 'Un livre rare', p_authors => array['A. Auteur'],
     p_isbn => '9782070360024')), true);
select set_config('test.custom_book',
  (select custom_book_id::text from public.copies where id = current_setting('test.isbn_copy')::uuid), true);
select set_config('test.isbn_copy_2',
  (select id::text from public.add_copy(p_custom_book_id => current_setting('test.custom_book')::uuid)), true);
select set_config('test.photo_copy',
  (select id::text from public.add_copy(p_title => 'Le Petit Prince', p_authors => array['Saint-Exupéry'])), true);
update public.copies set cover_url_snapshot = current_setting('test.hh_a') || '/covers/petit-prince.jpg'
where id = current_setting('test.photo_copy')::uuid;
select public.set_read_status(current_setting('test.member_a')::uuid,
  'custom:' || current_setting('test.custom_book'), 'reading');
select public.upsert_review(p_member_id => current_setting('test.member_a')::uuid,
  p_work_key => 'custom:' || current_setting('test.custom_book'), p_rating => 4);
-- She already had a status for the catalogue work: the furthest one is kept.
select public.set_read_status(current_setting('test.member_a')::uuid, 'ol:OL9W', 'to_read');
select pg_temp.logout();

-- The app cannot call the service functions.
select pg_temp.login('b3000000-0000-4000-8000-00000000000a');
select throws_ok($$ select * from public.catalogue_refresh_claim() $$, '42501', null,
  'a user cannot claim copies to check');
select throws_ok(
  $$ select public.catalogue_link_copy(current_setting('test.isbn_copy')::uuid, 'OL9W', 'OL9M', null, 'x', '{}', null) $$,
  '42501', null, 'nor link a copy without a suggestion');
select pg_temp.logout();

-- Claim: the copies to check, then nothing until next week.
set local role service_role;
create temp table claimed as
  select * from public.catalogue_refresh_claim(100, 7) c
  where c.copy_id in (current_setting('test.no_cover')::uuid, current_setting('test.isbn_copy')::uuid,
    current_setting('test.isbn_copy_2')::uuid, current_setting('test.photo_copy')::uuid);
select is((select count(*)::int from claimed), 4, 'the catalogue copy without cover and the custom copies are due');
select is((select isbn from claimed where copy_id = current_setting('test.isbn_copy_2')::uuid), '9782070360024',
  'a copy without its own ISBN gets the custom book''s');
select is((select count(*)::int from public.catalogue_refresh_claim(100, 7) c
  where c.copy_id = current_setting('test.no_cover')::uuid), 0, 'a checked copy is not due again this week');

-- Covers.
select throws_ok(
  $$ select public.catalogue_set_cover(current_setting('test.no_cover')::uuid, 'https://evil.example/pixel.gif') $$,
  '22023', null, 'only an Open Library cover is accepted');
select ok(public.catalogue_set_cover(current_setting('test.no_cover')::uuid,
  'https://covers.openlibrary.org/b/id/42-M.jpg'), 'a catalogue copy without cover gets one');
select is((select cover_url_snapshot from public.copies where id = current_setting('test.no_cover')::uuid),
  'https://covers.openlibrary.org/b/id/42-M.jpg', 'stored on the copy');
select ok(not public.catalogue_set_cover(current_setting('test.no_cover')::uuid,
  'https://covers.openlibrary.org/b/id/43-M.jpg'), 'an existing cover is never replaced');
select ok(not public.catalogue_set_cover(current_setting('test.photo_copy')::uuid,
  'https://covers.openlibrary.org/b/id/43-M.jpg'), 'nor set on a custom book');

-- Link by ISBN.
select is(public.catalogue_link_copy(current_setting('test.isbn_copy')::uuid, 'OL9W', 'OL9M', '9782070360024',
  'Un livre rare', array['Ada Auteur'], 'https://covers.openlibrary.org/b/id/9-M.jpg'), 2,
  'both copies of the custom book are linked');
select is((select count(*)::int from public.copies
  where id in (current_setting('test.isbn_copy')::uuid, current_setting('test.isbn_copy_2')::uuid)
    and ol_work_id = 'OL9W' and ol_edition_id = 'OL9M' and custom_book_id is null
    and work_key = 'ol:OL9W' and authors_snapshot = array['Ada Auteur']
    and cover_url_snapshot = 'https://covers.openlibrary.org/b/id/9-M.jpg'), 2,
  'they point to the edition, with its title, authors and cover');
select is((select status from public.reads
  where member_id = current_setting('test.member_a')::uuid and work_key = 'ol:OL9W'), 'reading',
  'the reading status follows the book (the furthest one wins)');
select is((select count(*)::int from public.reads where work_key = 'custom:' || current_setting('test.custom_book')),
  0, 'none is left on the custom key');
select is((select rating::int from public.reviews
  where member_id = current_setting('test.member_a')::uuid and work_key = 'ol:OL9W'), 4, 'the review follows too');
select is((select title_snapshot from public.reviews
  where member_id = current_setting('test.member_a')::uuid and work_key = 'ol:OL9W'), 'Un livre rare',
  'with a fresh snapshot');
select ok(exists (select 1 from public.custom_books where id = current_setting('test.custom_book')::uuid),
  'the custom book row stays');
select is(public.catalogue_link_copy(current_setting('test.isbn_copy')::uuid, 'OL8W', null, null, 'x', '{}', null), 0,
  'a copy already in the catalogue is not linked again');

-- Suggestion by title and author.
select ok(public.catalogue_suggest(current_setting('test.photo_copy')::uuid, 'OL7W', 'OL7M', null,
  'Le Petit Prince', array['Antoine de Saint-Exupéry'], 'https://covers.openlibrary.org/b/id/7-M.jpg'),
  'a title match is a suggestion');
reset role;

select pg_temp.login('b3000000-0000-4000-8000-00000000000c');
select is((select count(*)::int from public.catalogue_suggestions), 0, 'another library does not see it');
select throws_ok($$ select public.accept_catalogue_suggestion(current_setting('test.photo_copy')::uuid) $$,
  'P0002', null, 'nor accept it');
select pg_temp.logout();

select pg_temp.login('b3000000-0000-4000-8000-00000000000a');
select is((select ol_work_id from public.catalogue_suggestions where copy_id = current_setting('test.photo_copy')::uuid),
  'OL7W', 'the library sees the suggestion');
select public.dismiss_catalogue_suggestion(current_setting('test.photo_copy')::uuid);
select pg_temp.logout();

set local role service_role;
select ok(not public.catalogue_suggest(current_setting('test.photo_copy')::uuid, 'OL7W', 'OL7M', null,
  'Le Petit Prince', array['Antoine de Saint-Exupéry'], null), 'a dismissed work is not suggested again');
select ok(public.catalogue_suggest(current_setting('test.photo_copy')::uuid, 'OL6W', 'OL6M', null,
  'Le Petit Prince', array['Antoine de Saint-Exupéry'], 'https://covers.openlibrary.org/b/id/6-M.jpg'),
  'another work is');
reset role;

select pg_temp.login('b3000000-0000-4000-8000-00000000000a');
select is(public.accept_catalogue_suggestion(current_setting('test.photo_copy')::uuid), 1, 'a member accepts it');
select is((select cover_url_snapshot from public.copies where id = current_setting('test.photo_copy')::uuid),
  current_setting('test.hh_a') || '/covers/petit-prince.jpg', 'her own cover photo is kept');
select is((select count(*)::int from public.catalogue_suggestions where copy_id = current_setting('test.photo_copy')::uuid),
  0, 'and the suggestion is gone');
select pg_temp.logout();

select * from finish();
rollback;
