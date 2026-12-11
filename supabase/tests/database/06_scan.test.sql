-- Phase 2: shelf scan tables, processing RPCs, commit, Storage policies, realtime.
--   Household A: Alice. Household C: Carol.
begin;
create extension if not exists pgtap with schema extensions;
select plan(51);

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

create function pg_temp.as_service() returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  set local role service_role;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('b0000000-0000-4000-8000-00000000000a', 'alice-scan@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('b0000000-0000-4000-8000-00000000000c', 'carol-scan@example.com', '{"display_name": "Carol"}', 'authenticated', 'authenticated');
select set_config('test.hh_a', (select active_household_id::text from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_c', (select active_household_id::text from public.profiles where id = 'b0000000-0000-4000-8000-00000000000c'), true);

-- ---------------------------------------------------------------------------------------------
-- Client writes
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b0000000-0000-4000-8000-00000000000a');
select set_config('test.owned_copy', (select (public.add_copy(p_title => 'Germinal', p_ol_work_id => 'OL118986W')).id::text), true);

insert into public.scan_sessions (id, household_id, status, location)
values ('f0000000-0000-4000-8000-000000000001', current_setting('test.hh_a')::uuid, 'completed', 'Salon');
select is((select status from public.scan_sessions where id = 'f0000000-0000-4000-8000-000000000001'), 'capturing', 'a new session starts capturing, whatever the client sends');

insert into public.scan_photos (id, session_id, storage_path, status, width, height, tiles)
values ('f0000000-0000-4000-8000-000000000011', 'f0000000-0000-4000-8000-000000000001', 'elsewhere/x.jpg', 'done', 4032, 3024,
  '[{"x":0,"y":0,"width":0.6,"height":1},{"x":0.4,"y":0,"width":0.6,"height":1}]');
insert into public.scan_photos (id, session_id) values ('f0000000-0000-4000-8000-000000000012', 'f0000000-0000-4000-8000-000000000001');
select is(
  (select storage_path from public.scan_photos where id = 'f0000000-0000-4000-8000-000000000011'),
  current_setting('test.hh_a') || '/f0000000-0000-4000-8000-000000000001/f0000000-0000-4000-8000-000000000011.jpg',
  'the storage path is derived from the ids');
select is((select status from public.scan_photos where id = 'f0000000-0000-4000-8000-000000000011'), 'uploaded', 'a client cannot set the photo status');
update public.scan_photos set status = 'done', attempts = 9 where id = 'f0000000-0000-4000-8000-000000000011';
select is((select status || attempts from public.scan_photos where id = 'f0000000-0000-4000-8000-000000000011'), 'uploaded0', 'nor change it later');
select throws_ok(
  $$ insert into public.scan_photos (session_id, tiles) values ('f0000000-0000-4000-8000-000000000001', '[{"x":0.8,"y":0,"width":0.5,"height":1}]') $$,
  '23514', null, 'tiles must stay inside the photo');
select throws_ok(
  $$ update public.scan_sessions set status = 'review' where id = 'f0000000-0000-4000-8000-000000000001' $$,
  '22023', 'invalid_scan_session_change', 'a client cannot move a session to review');

insert into public.scan_items (session_id, raw_title, raw_author, match_status, proposed_work_id, resolution)
values ('f0000000-0000-4000-8000-000000000001', 'Le Hussard sur le toit', 'Jean Giono', 'matched', 'OL1W', 'accepted');
select results_eq(
  $$ select source, match_status, proposed_work_id, resolution from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Le Hussard sur le toit' $$,
  $$ values ('manual'::text, null::text, null::text, null::text) $$,
  'a client adds manual items only, without match or resolution');
select throws_ok(
  $$ insert into public.scan_items (session_id, raw_title, spine_crop_path) values ('f0000000-0000-4000-8000-000000000001', 'X', 'someone-else/crop.jpg') $$,
  '22023', 'invalid_storage_path', 'a spine crop must be in the household folder');
select throws_ok(
  $$ select public.scan_photo_claim('f0000000-0000-4000-8000-000000000011') $$,
  '42501', null, 'a client cannot claim a photo');
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- Processing (service role)
-- ---------------------------------------------------------------------------------------------
select pg_temp.as_service();
select set_config('test.claim1', public.scan_photo_claim('f0000000-0000-4000-8000-000000000011')::text, true);
select is(current_setting('test.claim1')::jsonb ->> 'outcome', 'claimed', 'an uploaded photo is claimed');
select is(current_setting('test.claim1')::jsonb #>> '{photo,household_id}', current_setting('test.hh_a'), 'the claim gives the household');
select is(jsonb_array_length(current_setting('test.claim1')::jsonb #> '{photo,tiles}'), 2, 'and the tiles');
select is(public.scan_photo_claim('f0000000-0000-4000-8000-000000000011') ->> 'outcome', 'already_processing', 'a running photo is not claimed twice');
select is((select status from public.scan_sessions where id = 'f0000000-0000-4000-8000-000000000001'), 'processing', 'the session is processing');

select is(
  public.scan_photo_complete(
    'f0000000-0000-4000-8000-000000000011',
    (current_setting('test.claim1')::jsonb ->> 'run_id')::uuid,
    '[{"raw_title":"Germinal","raw_author":"Zola","confidence":0.9,"bbox":[0.1,0.1,0.05,0.4],"unreadable":false,"match_status":"matched","proposed_work_id":"OL118986W","candidates":[{"work_id":"OL118986W","title":"Germinal","authors":["Émile Zola"],"cover_id":123}]},
      {"raw_title":"Candide","raw_author":"Voltaire","confidence":0.9,"bbox":[0.2,0.1,0.05,0.4],"unreadable":false,"match_status":"matched","proposed_work_id":"OL100672W","candidates":[{"work_id":"OL100672W","title":"Candide","authors":["Voltaire"],"cover_id":null}]},
      {"raw_title":"Inconnu","raw_author":null,"confidence":0.8,"bbox":[0.3,0.1,0.05,0.4],"unreadable":false,"match_status":"not_found","proposed_work_id":null,"candidates":[]},
      {"raw_title":null,"raw_author":null,"confidence":0.2,"bbox":[0.4,0.1,0.05,0.4],"unreadable":true,"match_status":"not_found","proposed_work_id":null,"candidates":[]}]',
    '{"provider":"fixture","model":"fixture/shelf-v1","vision_calls":2,"input_tokens":3000,"output_tokens":200,"latency_ms":12}'
  ),
  '{"items": 4, "applied": true}'::jsonb, 'the result of the current run is applied');
select is((select status from public.scan_photos where id = 'f0000000-0000-4000-8000-000000000011'), 'done', 'the photo is done');
select is((select existing_copy_id::text from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Germinal'), current_setting('test.owned_copy'), 'a book already owned is flagged');
select results_eq(
  $$ select status, model, input_tokens, items_count from public.scan_photo_runs where photo_id = 'f0000000-0000-4000-8000-000000000011' $$,
  $$ values ('done'::text, 'fixture/shelf-v1'::text, 3000, 4) $$,
  'the run is logged');
select is((select status from public.scan_sessions where id = 'f0000000-0000-4000-8000-000000000001'), 'processing', 'the session waits for its other photo');

-- The second photo fails once, then succeeds and sees the same books.
select set_config('test.claim2', public.scan_photo_claim('f0000000-0000-4000-8000-000000000012')::text, true);
select is(public.scan_photo_fail('f0000000-0000-4000-8000-000000000012', (current_setting('test.claim2')::jsonb ->> 'run_id')::uuid, 'Vision failed (HTTP 500)') ->> 'applied', 'true', 'a failure is recorded');
select results_eq(
  $$ select status, error from public.scan_photos where id = 'f0000000-0000-4000-8000-000000000012' $$,
  $$ values ('error'::text, 'Vision failed (HTTP 500)'::text) $$,
  'the photo is in error with its message');
select is((select status from public.scan_sessions where id = 'f0000000-0000-4000-8000-000000000001'), 'review', 'the session is reviewable once no photo waits');
select set_config('test.claim3', public.scan_photo_claim('f0000000-0000-4000-8000-000000000012')::text, true);
select is(current_setting('test.claim3')::jsonb ->> 'outcome', 'claimed', 'a photo in error is claimed again');
select is(
  public.scan_photo_complete('f0000000-0000-4000-8000-000000000012', (current_setting('test.claim2')::jsonb ->> 'run_id')::uuid, '[]', '{}') ->> 'applied',
  'false', 'a superseded run is discarded');
select is(
  public.scan_photo_complete(
    'f0000000-0000-4000-8000-000000000012',
    (current_setting('test.claim3')::jsonb ->> 'run_id')::uuid,
    '[{"raw_title":"Germinal","raw_author":"Zola","confidence":0.9,"bbox":[0.1,0.1,0.05,0.4],"unreadable":false,"match_status":"matched","proposed_work_id":"OL118986W","candidates":[]},
      {"raw_title":"INCONNU","raw_author":null,"confidence":0.8,"bbox":[0.3,0.1,0.05,0.4],"unreadable":false,"match_status":"not_found","proposed_work_id":null,"candidates":[]},
      {"raw_title":"Bel-Ami","raw_author":"Maupassant","confidence":0.9,"bbox":[0.5,0.1,0.05,0.4],"unreadable":false,"match_status":"ambiguous","proposed_work_id":null,"candidates":[{"work_id":"OL93842W","title":"Bel-Ami","authors":["Guy de Maupassant"],"cover_id":null}]}]'
  ) ->> 'applied',
  'true', 'the new run is applied');
select is(
  (select d.raw_title from public.scan_items i join public.scan_items d on d.id = i.duplicate_of_item_id
   where i.photo_id = 'f0000000-0000-4000-8000-000000000012' and i.raw_title = 'Germinal'),
  'Germinal', 'a book seen on another photo points to the first item');
select is(
  (select d.raw_title from public.scan_items i join public.scan_items d on d.id = i.duplicate_of_item_id
   where i.photo_id = 'f0000000-0000-4000-8000-000000000012' and i.raw_title = 'INCONNU'),
  'Inconnu', 'unmatched duplicates are found by their text');
select is((select count(*)::int from public.scan_photo_runs where photo_id = 'f0000000-0000-4000-8000-000000000012' and status = 'superseded'), 1, 'the superseded run is logged as such');
select is(public.scan_photo_claim('f0000000-0000-4000-8000-000000000011') ->> 'outcome', 'already_done', 'a done photo is not re-run');
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- Isolation
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b0000000-0000-4000-8000-00000000000c');
select is_empty($$ select 1 from public.scan_items $$, 'Carol sees no scan item');
select is_empty($$ select 1 from public.scan_photo_runs $$, 'Carol sees no scan run');
select throws_ok(
  $$ select public.commit_scan_session('f0000000-0000-4000-8000-000000000001') $$,
  'PT404', 'scan_session_not_found', 'Carol cannot commit Alice''s session');
select throws_ok(
  $$ insert into public.scan_items (session_id, raw_title) values ('f0000000-0000-4000-8000-000000000001', 'Intrus') $$,
  '42501', null, 'Carol cannot add an item to Alice''s session');
select pg_temp.logout();

-- ---------------------------------------------------------------------------------------------
-- Commit
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b0000000-0000-4000-8000-00000000000a');
select throws_ok(
  format($$ select public.commit_scan_session('f0000000-0000-4000-8000-000000000001', null, '[{"item_id":"%s","action":"accepted"}]') $$,
    (select id from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Inconnu')),
  '22023', 'invalid_decision', 'only a matched item can be accepted');
select throws_ok(
  format($$ select public.commit_scan_session('f0000000-0000-4000-8000-000000000001', null, '[{"item_id":"%s","action":"saved_custom"}]') $$,
    (select id from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and unreadable)),
  '22023', 'title_required', 'an unreadable spine needs a title to be saved');
select set_config('test.commit', public.commit_scan_session(
  'f0000000-0000-4000-8000-000000000001', 'Bureau',
  jsonb_build_array(
    jsonb_build_object('item_id', (select id from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Candide'), 'action', 'accepted'),
    jsonb_build_object('item_id', (select id from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Bel-Ami'), 'action', 'chose_candidate', 'work_id', 'OL93842W', 'location', 'Chambre'),
    jsonb_build_object('item_id', (select id from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Inconnu'), 'action', 'saved_custom', 'authors', jsonb_build_array('Anonyme')),
    jsonb_build_object('item_id', (select id from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Le Hussard sur le toit'), 'action', 'chose_candidate', 'work_id', 'OL2W', 'title', 'Le Hussard sur le toit', 'authors', jsonb_build_array('Jean Giono'))
  ))::text, true);
select is(
  current_setting('test.commit')::jsonb - 'sessionId',
  '{"added": 3, "custom": 1, "skipped": 0, "alreadyOwned": 1, "unreadable": 1}'::jsonb,
  'the commit summarises the session');
select results_eq(
  $$ select title_snapshot, location, added_via from public.copies where household_id = (select active_household_id from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a') and ol_work_id in ('OL100672W', 'OL93842W', 'OL2W') order by title_snapshot $$,
  $$ values ('Bel-Ami'::text, 'Chambre'::text, 'scan_shelf'::text), ('Candide', 'Bureau', 'scan_shelf'), ('Le Hussard sur le toit', 'Bureau', 'scan_shelf') $$,
  'catalogue copies are created with the snapshot and location');
select is(
  (select b.source || ':' || b.title || ':' || array_to_string(b.authors, ',') from public.copies c join public.custom_books b on b.id = c.custom_book_id where c.household_id = (select active_household_id from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a') and c.added_via = 'scan_shelf'),
  'scan:Inconnu:Anonyme', 'a custom book is created from the reading');
select is((select count(*)::int from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and resolution is null), 0, 'every item is resolved');
select is((select resolution from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Germinal' and duplicate_of_item_id is null), 'skipped', 'undecided items are skipped');
select results_eq(
  $$ select status, location from public.scan_sessions where id = 'f0000000-0000-4000-8000-000000000001' $$,
  $$ values ('completed'::text, 'Bureau'::text) $$,
  'the session is completed');
select is(
  public.commit_scan_session('f0000000-0000-4000-8000-000000000001', null,
    jsonb_build_array(jsonb_build_object('item_id', (select id from public.scan_items where session_id = 'f0000000-0000-4000-8000-000000000001' and raw_title = 'Germinal' and duplicate_of_item_id is null), 'action', 'accepted'))),
  current_setting('test.commit')::jsonb, 'a second commit changes nothing');
select is((select count(*)::int from public.copies where household_id = (select active_household_id from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a') and added_via = 'scan_shelf'), 4, 'no copy is created twice');

-- A session with a photo still uploading cannot be committed.
insert into public.scan_sessions (id, household_id) values ('f0000000-0000-4000-8000-000000000002', current_setting('test.hh_a')::uuid);
insert into public.scan_photos (session_id) values ('f0000000-0000-4000-8000-000000000002');
select throws_ok(
  $$ select public.commit_scan_session('f0000000-0000-4000-8000-000000000002') $$,
  '22023', 'photos_pending', 'photos still to analyse block the commit');
select pg_temp.logout();
select is((select count(*)::int from private.library_outbox o join public.copies c on c.id = o.copy_id where c.household_id = (select active_household_id from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a') and c.added_via = 'scan_shelf'), 4, 'the copies are queued for the library index');

-- ---------------------------------------------------------------------------------------------
-- Storage and realtime
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b0000000-0000-4000-8000-00000000000a');
insert into storage.objects (bucket_id, name) values ('scans', current_setting('test.hh_a') || '/s/p.jpg');
select is((select count(*)::int from storage.objects where bucket_id = 'scans' and name like current_setting('test.hh_a') || '/%'), 1, 'Alice writes and reads her household folder');
select throws_ok(
  format($$ insert into storage.objects (bucket_id, name) values ('scans', '%s/s/p.jpg') $$, current_setting('test.hh_c')),
  '42501', null, 'Alice cannot write in another household folder');
select pg_temp.logout();
select pg_temp.login('b0000000-0000-4000-8000-00000000000c');
select is_empty($$ select 1 from storage.objects where bucket_id in ('scans', 'covers') $$, 'Carol cannot read Alice''s files');
select pg_temp.logout();

select set_eq(
  $$ select tablename::text from pg_publication_tables where pubname = 'supabase_realtime' and tablename like 'scan_%' $$,
  $$ values ('scan_sessions'), ('scan_photos'), ('scan_items') $$,
  'scan tables are published to Realtime');

-- Phase 1 follow-ups: onboarding flag, optional read status.
select pg_temp.login('b0000000-0000-4000-8000-00000000000a');
select isnt((public.update_my_profile(p_onboarded => true)).onboarded_at, null, 'update_my_profile records the onboarding');
select is(
  (select pronargdefaults::int from pg_proc where oid = 'public.set_read_status(uuid, text, text, date)'::regprocedure),
  2, 'set_read_status p_status is optional (null clears)');
select pg_temp.logout();

select * from finish();
rollback;
