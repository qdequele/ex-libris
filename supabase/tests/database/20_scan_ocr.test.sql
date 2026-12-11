-- Text read on the phone (Apple text recognition) stored with a shelf photo: `scan_photos.ocr_lines`.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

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
  ('b2000000-0000-4000-8000-00000000000a', 'alice-ocr@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('b2000000-0000-4000-8000-00000000000c', 'carol-ocr@example.com', '{"display_name": "Carol"}', 'authenticated', 'authenticated');
select set_config('test.hh_a', (select active_household_id::text from public.profiles where id = 'b2000000-0000-4000-8000-00000000000a'), true);

select pg_temp.login('b2000000-0000-4000-8000-00000000000a');
insert into public.scan_sessions (id, household_id)
values ('f2000000-0000-4000-8000-000000000001', current_setting('test.hh_a')::uuid);

select lives_ok(
  $$ insert into public.scan_photos (id, session_id, width, height, tiles, ocr_lines)
     values ('f2000000-0000-4000-8000-000000000011', 'f2000000-0000-4000-8000-000000000001', 2400, 1800, '[]',
       '[{"text":"Germinal","confidence":0.9,"box":[0.1,0.2,0.02,0.5]},{"text":"Émile Zola","confidence":1,"box":[0.13,0.2,0.02,0.3]}]') $$,
  'the app stores the lines it read with the photo');
select lives_ok(
  $$ insert into public.scan_photos (id, session_id) values ('f2000000-0000-4000-8000-000000000012', 'f2000000-0000-4000-8000-000000000001') $$,
  'a photo without lines (older app, Android) is still accepted');
select is(
  (select jsonb_array_length(ocr_lines) from public.scan_photos where id = 'f2000000-0000-4000-8000-000000000011'),
  2, 'and reads them back');
select throws_ok(
  $$ insert into public.scan_photos (session_id, ocr_lines) values ('f2000000-0000-4000-8000-000000000001',
       '[{"text":"Germinal","confidence":0.9,"box":[0.95,0.2,0.1,0.5]}]') $$,
  '23514', null, 'a box must stay inside the photo');
select throws_ok(
  $$ insert into public.scan_photos (session_id, ocr_lines) values ('f2000000-0000-4000-8000-000000000001',
       '[{"text":"Germinal","box":[0.1,0.2,0.02,0.5]}]') $$,
  '23514', null, 'every line has a confidence');
select throws_ok(
  $$ insert into public.scan_photos (session_id, ocr_lines) values ('f2000000-0000-4000-8000-000000000001',
       '[{"text":"","confidence":1,"box":[0.1,0.2,0.02,0.5]}]') $$,
  '23514', null, 'and some text');
select throws_ok(
  $$ insert into public.scan_photos (session_id, ocr_lines) values ('f2000000-0000-4000-8000-000000000001',
       (select jsonb_agg('{"text":"x","confidence":1,"box":[0,0,0.1,0.1]}'::jsonb) from generate_series(1, 401))) $$,
  '23514', null, 'at most 400 lines');
select pg_temp.logout();

select pg_temp.login('b2000000-0000-4000-8000-00000000000c');
select is(
  (select count(*)::int from public.scan_photos where id = 'f2000000-0000-4000-8000-000000000011'),
  0, 'another household does not see the photo or its text');
select pg_temp.logout();

select * from finish();
rollback;
