-- Works only the BnF describes: a catalogue work id is Open Library's, or `BNF` + 16 hexadecimal
-- digits + `W`, wherever a work id is stored (copies, scan items, suggestions, work keys).
begin;
create extension if not exists pgtap with schema extensions;
select plan(16);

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
  ('b4000000-0000-4000-8000-00000000000a', 'alice-bnf@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated');
select set_config('test.hh_a',
  (select active_household_id::text from public.profiles where id = 'b4000000-0000-4000-8000-00000000000a'), true);

-- ---------------------------------------------------------------------------------------------
-- The rule
-- ---------------------------------------------------------------------------------------------
select ok(private.is_catalogue_work_id('OL45883W'), 'an Open Library work id is a catalogue work id');
select ok(private.is_catalogue_work_id('BNF0123456789abcdefW'), 'so is a BnF work id');
select ok(not private.is_catalogue_work_id('BNFcb34567890x'), 'the key of a BnF record is not a work id');
select ok(
  not private.is_catalogue_work_id('OL1M') and not private.is_catalogue_work_id('BNF0123W')
    and not private.is_catalogue_work_id('BNF0123456789ABCDEFW') and not private.is_catalogue_work_id(''),
  'nor is an edition id, a short or an uppercase hash');
select ok(
  private.is_valid_work_key('ol:BNF0123456789abcdefW') and private.is_valid_work_key('ol:OL45883W'),
  'the work key of a catalogue work is ol:<work id>, whoever describes the work');
select ok(
  not private.is_valid_work_key('BNF0123456789abcdefW') and not private.is_valid_work_key('ol:BNFcb34567890x'),
  'and nothing else');
select throws_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot)
     values (current_setting('test.hh_a')::uuid, 'BNFcb34567890x', 'x') $$,
  '23514', null, 'a copy needs a catalogue work id');

-- ---------------------------------------------------------------------------------------------
-- A copy, added from the search or the barcode
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('b4000000-0000-4000-8000-00000000000a');
select set_config('test.copy',
  (select id::text from public.add_copy(p_title => 'Les régimes, c''est fini !',
     p_ol_work_id => 'BNF0123456789abcdefW', p_isbn => '9782889118076')), true);
select is(
  (select work_key from public.copies where id = current_setting('test.copy')::uuid),
  'ol:BNF0123456789abcdefW', 'a copy of a BnF work has its work key');

-- ---------------------------------------------------------------------------------------------
-- The shelf scan
-- ---------------------------------------------------------------------------------------------
insert into public.scan_sessions (id, household_id)
values ('f4000000-0000-4000-8000-000000000001', current_setting('test.hh_a')::uuid);
insert into public.scan_photos (id, session_id)
values ('f4000000-0000-4000-8000-000000000011', 'f4000000-0000-4000-8000-000000000001');

select pg_temp.as_service();
select set_config('test.claim', public.scan_photo_claim('f4000000-0000-4000-8000-000000000011')::text, true);
select is(
  public.scan_photo_complete(
    'f4000000-0000-4000-8000-000000000011',
    (current_setting('test.claim')::jsonb ->> 'run_id')::uuid,
    '[{"raw_title":"Le violon cassé","raw_author":"Thuillier","confidence":0.9,"bbox":[0.1,0.1,0.05,0.4],"unreadable":false,"match_status":"matched","proposed_work_id":"BNFfedcba9876543210W","candidates":[{"work_id":"BNFfedcba9876543210W","title":"Le violon cassé","authors":["Amédée Thuillier"],"cover_id":null}]},
      {"raw_title":"Poésies","raw_author":"Rimbaud","confidence":0.9,"bbox":[0.2,0.1,0.05,0.4],"unreadable":false,"match_status":"ambiguous","proposed_work_id":null,"candidates":[{"work_id":"BNF00000000000000aaW","title":"Poésies","authors":["Arthur Rimbaud"],"cover_id":null}]}]',
    '{"provider":"fixture","model":"fixture/shelf-v1","vision_calls":1,"input_tokens":1,"output_tokens":1,"latency_ms":1}'
  ),
  '{"items": 2, "applied": true}'::jsonb, 'a scan may propose a BnF work');
reset role;
select results_eq(
  $$ select conrelid::regclass::text, pg_get_constraintdef(oid) from pg_constraint
     where conname in ('scan_items_proposed_work_id_check', 'catalogue_suggestions_ol_work_id_check')
     order by 1 $$,
  $$ values ('catalogue_suggestions'::text, 'CHECK (private.is_catalogue_work_id(ol_work_id))'::text),
            ('scan_items', 'CHECK (private.is_catalogue_work_id(proposed_work_id))') $$,
  'scan items and suggestions take catalogue work ids only');

select pg_temp.login('b4000000-0000-4000-8000-00000000000a');
select throws_ok(
  format($$ select public.commit_scan_session('f4000000-0000-4000-8000-000000000001', null, '[{"item_id":"%s","action":"chose_candidate","work_id":"BNFcb34567890x"}]') $$,
    (select id from public.scan_items where session_id = 'f4000000-0000-4000-8000-000000000001' and raw_title = 'Poésies')),
  '22023', 'invalid_decision', 'a decision needs a catalogue work id');
select is(
  public.commit_scan_session(
    'f4000000-0000-4000-8000-000000000001', 'Salon',
    jsonb_build_array(
      jsonb_build_object('item_id', (select id from public.scan_items where session_id = 'f4000000-0000-4000-8000-000000000001' and raw_title = 'Le violon cassé'), 'action', 'accepted'),
      jsonb_build_object('item_id', (select id from public.scan_items where session_id = 'f4000000-0000-4000-8000-000000000001' and raw_title = 'Poésies'), 'action', 'chose_candidate', 'work_id', 'BNF00000000000000aaW')
    )) - 'sessionId',
  '{"added": 2, "custom": 0, "skipped": 0, "alreadyOwned": 0, "unreadable": 0}'::jsonb,
  'the commit adds the BnF works, proposed or chosen');
select results_eq(
  $$ select title_snapshot, work_key from public.copies where household_id = current_setting('test.hh_a')::uuid and added_via = 'scan_shelf' order by title_snapshot $$,
  $$ values ('Le violon cassé'::text, 'ol:BNFfedcba9876543210W'::text), ('Poésies', 'ol:BNF00000000000000aaW') $$,
  'with their work keys');

-- ---------------------------------------------------------------------------------------------
-- The daily catalogue check: a custom book the BnF knows
-- ---------------------------------------------------------------------------------------------
select set_config('test.custom_copy',
  (select id::text from public.add_copy(p_title => 'Un livre rare', p_authors => array['A. Auteur'],
     p_isbn => '9782070360024')), true);
select set_config('test.custom_copy_2',
  (select id::text from public.add_copy(p_title => 'Un autre livre', p_authors => array['A. Auteur'])), true);
select pg_temp.as_service();
select is(
  public.catalogue_link_copy(current_setting('test.custom_copy')::uuid, 'BNFaaaaaaaaaaaaaaaaW', null,
    '9782070360024', 'Un livre rare', array['Ada Auteur'], null),
  1, 'a custom book is linked to the BnF work holding its ISBN');
select is(
  (select work_key from public.copies where id = current_setting('test.custom_copy')::uuid),
  'ol:BNFaaaaaaaaaaaaaaaaW', 'and takes its work key');
select ok(
  public.catalogue_suggest(current_setting('test.custom_copy_2')::uuid, 'BNFbbbbbbbbbbbbbbbbW', null, null,
    'Un autre livre', array['Ada Auteur'], null),
  'a BnF work may be suggested for a custom book');
reset role;

select * from finish();
rollback;
