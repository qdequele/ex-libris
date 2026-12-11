-- Phase 3 security review, finding 13: a copy changes library only through move_copy.
--   Ada: libraries A1 and A2. Bea: library B.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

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
  ('e3000000-0000-4000-8000-00000000000a', 'ada-fix@example.com', '{"display_name": "Ada"}', 'authenticated', 'authenticated'),
  ('e3000000-0000-4000-8000-00000000000b', 'bea-fix@example.com', '{"display_name": "Bea"}', 'authenticated', 'authenticated');
select set_config('test.hh_a1', (select active_household_id::text from public.profiles where id = 'e3000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_b', (select active_household_id::text from public.profiles where id = 'e3000000-0000-4000-8000-00000000000b'), true);

select pg_temp.login('e3000000-0000-4000-8000-00000000000a');
select set_config('test.hh_a2', (select (public.create_household('Grenier')).id::text), true);
select set_config('test.copy', (select (public.add_copy(p_title => 'Carnet', p_location => 'Salon', p_household_id => current_setting('test.hh_a1')::uuid)).id::text), true);

select throws_ok(
  format('update public.copies set household_id = %L where id = %L', current_setting('test.hh_a2'), current_setting('test.copy')),
  '42501', null, 'household_id is not writable by the API roles');
select throws_ok(
  format('select public.move_copy(%L, %L)', current_setting('test.copy'), current_setting('test.hh_b')),
  '42501', 'not_a_household_member', 'move_copy: the target must be one of my libraries');
select is(
  (public.move_copy(current_setting('test.copy')::uuid, current_setting('test.hh_a2')::uuid)).household_id::text,
  current_setting('test.hh_a2'), 'move_copy moves it to my other library');
select is(
  (select location from public.copies where id = current_setting('test.copy')::uuid), null,
  'without its location');
select is(
  (select b.household_id::text from public.copies c join public.custom_books b on b.id = c.custom_book_id where c.id = current_setting('test.copy')::uuid),
  current_setting('test.hh_a2'), 'its custom book is copied into the target library');
select is(
  (select e->>'type' || ' ' || (e->'to'->>'household_name') from jsonb_array_elements(public.copy_provenance(current_setting('test.copy')::uuid)) e where e->>'type' = 'moved'),
  'moved Grenier', 'the move is in the provenance');

-- Bea is not a member of the copy's library.
select pg_temp.login('e3000000-0000-4000-8000-00000000000b');
select throws_ok(
  format('select public.move_copy(%L, %L)', current_setting('test.copy'), current_setting('test.hh_b')),
  'PT404', 'copy_not_found', 'move_copy: only a member of the copy''s library');

-- A lent copy stays.
reset role;
insert into public.friendships (user_a, user_b, status) values ('e3000000-0000-4000-8000-00000000000a', 'e3000000-0000-4000-8000-00000000000b', 'accepted');
select pg_temp.login('e3000000-0000-4000-8000-00000000000a');
select public.lend_copy(current_setting('test.copy')::uuid, 'loan', 'e3000000-0000-4000-8000-00000000000b');
select throws_ok(
  format('select public.move_copy(%L, %L)', current_setting('test.copy'), current_setting('test.hh_a1')),
  'PT409', 'copy_not_available', 'a copy with an open loan does not move');
select is(
  (public.move_copy(current_setting('test.copy')::uuid, current_setting('test.hh_a2')::uuid)).household_id::text,
  current_setting('test.hh_a2'), 'moving to its own library returns it unchanged');

select * from finish();
rollback;
