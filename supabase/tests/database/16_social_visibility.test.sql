-- Phase 4: what friends see of a library and of a person, reviews.
--   Library L: Léa (owner), Marc (member), Kid (managed). Fred: Léa's friend, own library F.
--   Nora: nobody's friend.
begin;
create extension if not exists pgtap with schema extensions;
select plan(55);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('f2000000-0000-4000-8000-00000000000a', 'lea-v@example.com', '{"display_name": "Léa"}', 'authenticated', 'authenticated'),
  ('f2000000-0000-4000-8000-00000000000b', 'marc-v@example.com', '{"display_name": "Marc"}', 'authenticated', 'authenticated'),
  ('f2000000-0000-4000-8000-00000000000f', 'fred-v@example.com', '{"display_name": "Fred"}', 'authenticated', 'authenticated'),
  ('f2000000-0000-4000-8000-00000000000e', 'nora-v@example.com', '{"display_name": "Nora"}', 'authenticated', 'authenticated');
select set_config('test.hh_l', (select active_household_id::text from public.profiles where id = 'f2000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_f', (select active_household_id::text from public.profiles where id = 'f2000000-0000-4000-8000-00000000000f'), true);
insert into public.household_members (household_id, user_id, display_name) values
  (current_setting('test.hh_l')::uuid, 'f2000000-0000-4000-8000-00000000000b', 'Marc');
insert into public.household_members (household_id, display_name, is_managed) values
  (current_setting('test.hh_l')::uuid, 'Kid', true);
insert into public.friendships (user_a, user_b, status) values
  ('f2000000-0000-4000-8000-00000000000a', 'f2000000-0000-4000-8000-00000000000f', 'accepted');
select set_config('test.me_lea', (select id::text from public.household_members where user_id = 'f2000000-0000-4000-8000-00000000000a'), true);
select set_config('test.me_marc', (select id::text from public.household_members where user_id = 'f2000000-0000-4000-8000-00000000000b' and household_id = current_setting('test.hh_l')::uuid), true);
select set_config('test.me_kid', (select id::text from public.household_members where display_name = 'Kid' and household_id = current_setting('test.hh_l')::uuid), true);
select set_config('test.me_fred', (select id::text from public.household_members where user_id = 'f2000000-0000-4000-8000-00000000000f'), true);

select pg_temp.login('f2000000-0000-4000-8000-00000000000a');
select set_config('test.germinal', (public.add_copy(p_title => 'Germinal', p_authors => '{Émile Zola}', p_ol_work_id => 'OL900001W', p_location => 'Salon', p_cover_url => 'https://covers.openlibrary.org/b/id/1-M.jpg'))::text, true);
select set_config('test.germinal', (select id::text from public.copies where title_snapshot = 'Germinal' and household_id = current_setting('test.hh_l')::uuid), true);
select public.add_copy(p_title => 'Nana', p_authors => '{Émile Zola}', p_ol_work_id => 'OL900002W', p_location => 'Chambre', p_cover_url => current_setting('test.hh_l') || '/cover.jpg');
select public.lend_copy((select id from public.copies where title_snapshot = 'Nana' and household_id = current_setting('test.hh_l')::uuid), 'loan', p_to_name => 'Paulette');
select public.set_read_status(current_setting('test.me_lea')::uuid, 'ol:OL900001W', 'read');
select public.set_read_status(current_setting('test.me_kid')::uuid, 'ol:OL900002W', 'read');
select public.upsert_review(current_setting('test.me_lea')::uuid, 'ol:OL900001W', 4, 'Très fort');
select public.upsert_review(current_setting('test.me_lea')::uuid, 'ol:OL900003W', 1, 'Pour moi seule', true, 'Secret', '{X}');
select public.upsert_review(current_setting('test.me_kid')::uuid, 'ol:OL900001W', 2, 'Trop long');
select pg_temp.login('f2000000-0000-4000-8000-00000000000b');
select public.upsert_review(current_setting('test.me_marc')::uuid, 'ol:OL900001W', 5, null);

-- ---------------------------------------------------------------------------------------------
-- Friend of a member, library 'friends' (default)
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('f2000000-0000-4000-8000-00000000000f');
select is((select public.friend_libraries('f2000000-0000-4000-8000-00000000000a')->0->>'name'), 'Bibliothèque de Léa', 'friend: sees the library');
select is((select public.friend_libraries('f2000000-0000-4000-8000-00000000000a')->0->>'copies_count'), '2', 'with its copy count');
select is((select public.friend_libraries('f2000000-0000-4000-8000-00000000000a')->0->>'available_count'), '1', 'and how many are available');
select is((select public.friend_libraries('f2000000-0000-4000-8000-00000000000a')->0->'friends'),
  '[{"user_id": "f2000000-0000-4000-8000-00000000000a", "display_name": "Léa"}]'::jsonb,
  'the members named are my friends only (not Marc, not Kid)');

create temporary table fl as
  select public.friend_library_copies(current_setting('test.hh_l')::uuid) as j;
select is((select (j->>'total')::int from fl), 2, 'the copies');
select is((select jsonb_agg(i->>'availability' order by i->>'title') from fl, jsonb_array_elements(j->'items') i), '["available", "lent"]'::jsonb, 'available / lent');
select is((select array(select distinct k from fl, jsonb_array_elements(j->'items') i, jsonb_object_keys(i) k order by 1)),
  array['authors', 'availability', 'copy_id', 'cover_url', 'ol_work_id', 'title', 'work_key'], 'book fields and availability only');
select ok((select j::text !~ '(Salon|Chambre|Paulette)' from fl), 'no location, no borrower');
select is((select i->>'cover_url' from fl, jsonb_array_elements(j->'items') i where i->>'title' = 'Nana'), null, 'never a Storage path');
select is((select i->>'cover_url' from fl, jsonb_array_elements(j->'items') i where i->>'title' = 'Germinal'), 'https://covers.openlibrary.org/b/id/1-M.jpg', 'an Open Library cover is kept');
select is((select public.friend_library_copies(current_setting('test.hh_l')::uuid, 'zola')->>'total'), '2', 'search on authors');
select is((select public.friend_library_copies(current_setting('test.hh_l')::uuid, 'germ')->'items'->0->>'title'), 'Germinal', 'search on title');
select is((select jsonb_array_length(public.friend_library_copies(current_setting('test.hh_l')::uuid, null, 1, 1)->'items')), 1, 'paginated');
select is((select count(*)::int from public.copies where household_id = current_setting('test.hh_l')::uuid), 0, 'still no row of the copies table');

-- Activity
create temporary table fp as select public.friend_profile('f2000000-0000-4000-8000-00000000000a') as j;
select is((select j->>'shares_activity' from fp), 'true', 'Léa shares her activity (friends)');
select is((select jsonb_agg(r->>'work_key') from fp, jsonb_array_elements(j->'recent_reads') r), '["ol:OL900001W"]'::jsonb, 'her reads, not the managed profile''s');
select is((select j->'recent_reads'->0->'book'->>'title' from fp), 'Germinal', 'with the book');
select is((select jsonb_agg(r->>'work_key') from fp, jsonb_array_elements(j->'reviews') r), '["ol:OL900001W"]'::jsonb, 'her non-private reviews');
select is((select j->'counts' from fp), '{"read": 1, "reviews": 1}'::jsonb, 'counts');

-- Reviews of a work
create temporary table wr as select public.work_reviews('ol:OL900001W') as j;
select is((select jsonb_agg(r->>'author_name') from wr, jsonb_array_elements(j->'reviews') r), '["Léa"]'::jsonb, 'Fred sees his friend''s review only (not Marc''s, not Kid''s)');
select is((select j->'reviews'->0->>'source' from wr), 'friend', 'as a friend''s');
select is((select j->'reviews'->0->>'member_id' from wr), null, 'without the member id of another library');
select is((select (j->>'average')::float8 from wr), 4::float8, 'average of what he sees');
select is((select public.work_reviews('ol:OL900003W')->>'count'), '0', 'a private review is never shown to friends');

-- ---------------------------------------------------------------------------------------------
-- Member: everything of the library, friend RPCs do not list it
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('f2000000-0000-4000-8000-00000000000b');
create temporary table wm as select public.work_reviews('ol:OL900001W') as j;
grant select on wm to authenticated;
select is((select jsonb_agg(r->>'author_name' order by r->>'author_name') from wm, jsonb_array_elements(j->'reviews') r), '["Kid", "Léa", "Marc"]'::jsonb, 'a member sees the library''s reviews');
select is((select round((j->>'average')::numeric, 2) from wm), 3.67, 'and their average');
select is((select public.work_reviews('ol:OL900003W')->>'count'), '0', 'not Léa''s private one');
select is((select count(*)::int from public.copies where household_id = current_setting('test.hh_l')::uuid), 2, 'a member reads the copies');
select throws_ok($$select public.friend_libraries('f2000000-0000-4000-8000-00000000000a')$$, '22023', 'not_a_friend', 'friend RPCs need a friendship');
select is((select public.work_reviews('ol:OL900001W')->'reviews'->0->>'member_id') is not null, true, 'member ids within my library');
select pg_temp.login('f2000000-0000-4000-8000-00000000000a');
select is((select public.work_reviews('ol:OL900003W')->'reviews'->0->>'private'), 'true', 'the author sees her private review');

-- ---------------------------------------------------------------------------------------------
-- Non-friend
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('f2000000-0000-4000-8000-00000000000e');
select throws_ok($$select public.friend_libraries('f2000000-0000-4000-8000-00000000000a')$$, '22023', 'not_a_friend', 'non-friend: no library list');
select throws_ok(format('select public.friend_library_copies(%L)', current_setting('test.hh_l')), 'PT404', 'household_not_found', 'non-friend: no copies');
select throws_ok($$select public.friend_profile('f2000000-0000-4000-8000-00000000000a')$$, '22023', 'not_a_friend', 'non-friend: no profile');
select is((select public.work_reviews('ol:OL900001W')->>'count'), '0', 'non-friend: no reviews');

-- ---------------------------------------------------------------------------------------------
-- Library 'private'; person 'private'
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('f2000000-0000-4000-8000-00000000000b');
select throws_ok(format('select public.set_household_friends_visibility(%L, ''private'')', current_setting('test.hh_l')), '42501', 'not_household_owner', 'only the owner changes it');
select pg_temp.login('f2000000-0000-4000-8000-00000000000a');
select throws_ok(format('select public.set_household_friends_visibility(%L, ''public'')', current_setting('test.hh_l')), '22023', 'invalid_visibility', 'private or friends');
select is((select public.set_household_friends_visibility(current_setting('test.hh_l')::uuid, 'private')->>'friends_visibility'), 'private', 'Léa makes the library private');
select is((select h->>'friends_visibility' from jsonb_array_elements(public.get_my_context()->'households') h), 'private', 'get_my_context carries it');
select pg_temp.login('f2000000-0000-4000-8000-00000000000f');
select is((select jsonb_array_length(public.friend_libraries('f2000000-0000-4000-8000-00000000000a'))), 0, 'private library: not listed');
select throws_ok(format('select public.friend_library_copies(%L)', current_setting('test.hh_l')), 'PT404', 'household_not_found', 'private library: no copies');
reset role;
update public.profiles set library_visibility = 'private' where id = 'f2000000-0000-4000-8000-00000000000a';
select pg_temp.login('f2000000-0000-4000-8000-00000000000f');
select is((select public.friend_profile('f2000000-0000-4000-8000-00000000000a') - 'user_id' - 'avatar_url' - 'libraries'),
  '{"counts": {"read": 0, "reviews": 0}, "reviews": [], "display_name": "Léa", "recent_reads": [], "shares_activity": false}'::jsonb,
  'a private person: name only');
select is((select public.work_reviews('ol:OL900001W')->>'count'), '0', 'and no review attributed to her');

-- Unfriending takes effect at once.
reset role;
update public.profiles set library_visibility = 'friends' where id = 'f2000000-0000-4000-8000-00000000000a';
update public.households set friends_visibility = 'friends' where id = current_setting('test.hh_l')::uuid;
select pg_temp.login('f2000000-0000-4000-8000-00000000000f');
select ok((select public.remove_friend('f2000000-0000-4000-8000-00000000000a')), 'Fred unfriends Léa');
select throws_ok(format('select public.friend_library_copies(%L)', current_setting('test.hh_l')), 'PT404', 'household_not_found', 'unfriended: no copies');
select is((select public.work_reviews('ol:OL900001W')->>'count'), '0', 'unfriended: no reviews');

-- ---------------------------------------------------------------------------------------------
-- Review limits
-- ---------------------------------------------------------------------------------------------
select set_config('test.me_fred', current_setting('test.me_fred'), true);
select throws_ok(format('select public.upsert_review(%L, ''ol:OL900001W'', 6)', current_setting('test.me_fred')), '22023', 'invalid_rating', 'rating 1..5');
select throws_ok(format('select public.upsert_review(%L, ''ol:OL900001W'', null, %L)', current_setting('test.me_fred'), repeat('a', 2001)), '22023', 'invalid_comment', 'comment up to 2000 characters');
select throws_ok(format('select public.upsert_review(%L, ''ol:OL900001W'', null, ''  '')', current_setting('test.me_fred')), '22023', 'empty_review', 'a rating or a comment');
select throws_ok(format('select public.upsert_review(%L, ''isbn:1'', 3)', current_setting('test.me_fred')), '22023', 'invalid_work_key', 'a valid work key');
select throws_ok(format('select public.upsert_review(%L, ''ol:OL900001W'', 3)', current_setting('test.me_lea')), 'PT404', 'member_not_found', 'only my own members');
select throws_ok(format('select public.delete_review(%L, ''ol:OL900001W'')', current_setting('test.me_lea')), 'PT404', 'member_not_found', 'nor delete theirs');
select is((select public.upsert_review(current_setting('test.me_fred')::uuid, 'ol:OL900009W', 3, null, false, 'Hors bibliothèque', '{Anonyme}', 'secret/path.jpg') - 'created_at' - 'updated_at' - 'member_id'),
  '{"title": "Hors bibliothèque", "authors": ["Anonyme"], "comment": null, "rating": 3, "private": false, "work_key": "ol:OL900009W", "cover_url": null}'::jsonb,
  'a book I do not own: the snapshot comes from the arguments (no Storage path)');
select is((select public.upsert_review(current_setting('test.me_fred')::uuid, 'ol:OL900009W', null, 'Finalement')->>'title'), 'Hors bibliothèque', 'an update keeps the snapshot');
select ok((select public.delete_review(current_setting('test.me_fred')::uuid, 'ol:OL900009W')), 'and deletes it');

select * from finish();
rollback;
