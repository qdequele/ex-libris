-- Phase 3: invitations (household, friend), joining, several libraries, leave / transfer /
-- remove / delete, friends, throttling.
--   Alice (owner of A), Bob (B), Carol (C), Dave (D).
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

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
  ('c0000000-0000-4000-8000-00000000000a', 'alice-p3@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated'),
  ('c0000000-0000-4000-8000-00000000000b', 'bob-p3@example.com', '{"display_name": "Bob"}', 'authenticated', 'authenticated'),
  ('c0000000-0000-4000-8000-00000000000c', 'carol-p3@example.com', '{"display_name": "Carol"}', 'authenticated', 'authenticated'),
  ('c0000000-0000-4000-8000-00000000000d', 'dave-p3@example.com', '{"display_name": "Dave"}', 'authenticated', 'authenticated');
select set_config('test.hh_a', (select active_household_id::text from public.profiles where id = 'c0000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_b', (select active_household_id::text from public.profiles where id = 'c0000000-0000-4000-8000-00000000000b'), true);
select set_config('test.hh_c', (select active_household_id::text from public.profiles where id = 'c0000000-0000-4000-8000-00000000000c'), true);

-- ---------------------------------------------------------------------------------------------
-- Household invite
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('c0000000-0000-4000-8000-00000000000a');
select public.add_copy(p_title => 'Germinal', p_ol_work_id => 'OL118986W');
create temporary table inv as select public.create_household_invite() as j;
grant select on inv to authenticated;
select is((select j->>'type' from inv), 'household', 'a household invite');
select ok((select j->>'code' ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{10}$' from inv), 'with a 10-character code of the unambiguous alphabet');
select ok((select j->>'token' ~ '^[0-9a-f]{48}$' from inv), 'and a 48-hex token');
select is((select j->>'household_id' from inv), current_setting('test.hh_a'), 'for the active library by default');
select ok((select (j->>'expires_at')::timestamptz between now() + interval '13 days 23 hours' and now() + interval '14 days 1 hour' from inv), 'valid for 14 days');
select is((select jsonb_array_length(public.my_invites())), 1, 'listed in my pending invites');
select throws_ok('select public.accept_invite((select j->>''token'' from inv))', '22023', 'own_invite', 'one cannot accept one''s own invite');
select throws_ok(format('select public.create_household_invite(%L)', current_setting('test.hh_b')), '42501', 'not_a_household_member', 'nor invite to a library one is not in');

select pg_temp.login('c0000000-0000-4000-8000-00000000000b');
select is(
  (select jsonb_build_object('type', p->'type', 'status', p->'status', 'inviter', p->'inviter'->'display_name', 'library', p->'household'->'name', 'own', p->'is_own')
   from (select public.preview_invite(lower(substr(j->>'code', 1, 5)) || '-' || lower(substr(j->>'code', 6))) as p from inv) x),
  jsonb_build_object('type', 'household', 'status', 'pending', 'inviter', 'Alice', 'library', 'Bibliothèque de Alice', 'own', false),
  'preview by code, case and dashes ignored');
select is((select (select array_agg(k order by k) from jsonb_object_keys(public.preview_invite(j->>'token')) k) from inv),
  array['accepted_by_me', 'expires_at', 'household', 'id', 'inviter', 'is_own', 'loan', 'status', 'type'], 'the preview discloses nothing else');
select is((select public.preview_invite('ZZZZZZZZZZ')->>'message'), 'invite_not_found', 'an unknown code answers invite_not_found');

select is(
  (select r->>'household_id' from (select public.accept_invite((select j->>'token' from inv)) as r) x),
  current_setting('test.hh_a'), 'Bob joins Alice''s library');
select is((select role from public.household_members where household_id = current_setting('test.hh_a')::uuid and user_id = 'c0000000-0000-4000-8000-00000000000b'), 'member', 'as a member');
select is((select display_name from public.household_members where household_id = current_setting('test.hh_a')::uuid and user_id = 'c0000000-0000-4000-8000-00000000000b'), 'Bob', 'with his profile name');
select is((select active_household_id::text from public.profiles where id = 'c0000000-0000-4000-8000-00000000000b'), current_setting('test.hh_a'), 'which becomes his active library');
select is((select count(*) from public.copies where household_id = current_setting('test.hh_a')::uuid), 1::bigint, 'he sees its books');
select is((select (public.accept_invite((select j->>'code' from inv)))->>'already_accepted'), 'true', 'accepting again is harmless');
select is((select count(*) from public.invites), 1::bigint, 'he reads the invite he accepted');

select pg_temp.login('c0000000-0000-4000-8000-00000000000c');
select throws_ok('select public.accept_invite((select j->>''token'' from inv))', 'PT409', 'invite_already_used', 'an invite is single use');
select is((select count(*) from public.invites), 0::bigint, 'Carol reads no invite of others');

select pg_temp.logout();
select is(
  (select count(*) from public.notifications where user_id = 'c0000000-0000-4000-8000-00000000000a' and type = 'household_joined' and payload->>'member_name' = 'Bob'),
  1::bigint, 'Alice is told Bob joined');

-- ---------------------------------------------------------------------------------------------
-- Revoked, expired, throttled
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('c0000000-0000-4000-8000-00000000000a');
create temporary table inv2 as select public.create_household_invite() as j;
grant select on inv2 to authenticated;
create temporary table inv3 as select public.create_household_invite() as j;
grant select on inv3 to authenticated;
select is((select public.revoke_invite((j->>'id')::uuid)->>'status' from inv2), 'revoked', 'the creator revokes an invite');
select is((select jsonb_array_length(public.my_invites())), 1, 'it leaves the pending list');
select pg_temp.logout();
update public.invites set expires_at = now() - interval '1 minute' where id = (select (j->>'id')::uuid from inv3);

select pg_temp.login('c0000000-0000-4000-8000-00000000000b');
select throws_ok('select public.revoke_invite((select (j->>''id'')::uuid from inv3))', 'PT404', 'invite_not_found', 'only its creator revokes it');
select pg_temp.login('c0000000-0000-4000-8000-00000000000c');
select throws_ok('select public.accept_invite((select j->>''token'' from inv2))', 'PT410', 'invite_revoked', 'a revoked invite cannot be accepted');
select throws_ok('select public.accept_invite((select j->>''code'' from inv3))', 'PT410', 'invite_expired', 'nor an expired one');
select is((select public.preview_invite(j->>'token')->>'status' from inv3), 'expired', 'the preview says it expired');

select public.preview_invite('2222222' || n) from generate_series(100, 109) n;
select throws_ok('select public.preview_invite(''3333333333'')', 'PT429', 'too_many_attempts', 'ten unknown codes in 15 minutes block the lookups');
select throws_ok('select public.accept_invite((select j->>''code'' from inv))', 'PT429', 'too_many_attempts', 'accepting too');
select pg_temp.logout();
delete from private.invite_lookup_failures where user_id = 'c0000000-0000-4000-8000-00000000000c';

-- ---------------------------------------------------------------------------------------------
-- Friends
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('c0000000-0000-4000-8000-00000000000a');
create temporary table finv as select public.create_friend_invite() as j;
grant select on finv to authenticated;
select is((select j->>'household_id' from finv), null, 'a friend invite has no library');
select pg_temp.login('c0000000-0000-4000-8000-00000000000d');
select is((select public.preview_invite(j->>'code')->'household' from finv), 'null'::jsonb, 'nor does its preview');
select is((select public.accept_invite(j->>'token')->>'friend_user_id' from finv), 'c0000000-0000-4000-8000-00000000000a', 'Dave accepts Alice''s friend invite');
select is((select public.my_friends()->0->>'display_name'), 'Alice', 'Alice is his friend');
select is((select count(*) from public.friendships), 1::bigint, 'he reads that friendship');
select is((select count(*) from public.household_members where household_id = current_setting('test.hh_a')::uuid), 0::bigint, 'but sees nothing of her library');
select pg_temp.login('c0000000-0000-4000-8000-00000000000a');
select is((select public.my_friends()->0->>'display_name'), 'Dave', 'and he is hers');
select pg_temp.logout();
select is((select count(*) from public.notifications where user_id = 'c0000000-0000-4000-8000-00000000000a' and type = 'invite_accepted'), 1::bigint, 'Alice is told her invite was accepted');
select pg_temp.login('c0000000-0000-4000-8000-00000000000d');
select ok(public.remove_friend('c0000000-0000-4000-8000-00000000000a'), 'Dave removes Alice');
select is(public.my_friends(), '[]'::jsonb, 'they are no longer friends');

-- ---------------------------------------------------------------------------------------------
-- Owner, members, leaving, deleting
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('c0000000-0000-4000-8000-00000000000b');
select throws_ok(
  format('select public.remove_household_member(%L)', (select id from public.household_members where household_id = current_setting('test.hh_a')::uuid and role = 'owner')),
  '42501', 'not_household_owner', 'a member cannot remove anyone');
select pg_temp.login('c0000000-0000-4000-8000-00000000000a');
select throws_ok(format('select public.leave_household(%L)', current_setting('test.hh_a')), 'PT409', 'owner_must_transfer', 'the owner cannot leave while others remain');
select is(
  (select public.transfer_household_ownership(current_setting('test.hh_a')::uuid,
    (select id from public.household_members where household_id = current_setting('test.hh_a')::uuid and user_id = 'c0000000-0000-4000-8000-00000000000b'))->>'household_id'),
  current_setting('test.hh_a'), 'Alice hands the library to Bob');
select is((select role from public.household_members where household_id = current_setting('test.hh_a')::uuid and user_id = 'c0000000-0000-4000-8000-00000000000a'), 'member', 'and becomes a member');
create temporary table left_a as select public.leave_household(current_setting('test.hh_a')::uuid) as j;
grant select on left_a to authenticated;
select is((select j->>'household_deleted' from left_a), 'false', 'then leaves it; it stays with Bob');
select isnt((select j->>'active_household_id' from left_a), current_setting('test.hh_a'), 'Alice gets another active library');
select is(
  (select role from public.household_members where user_id = 'c0000000-0000-4000-8000-00000000000a' and household_id = (select (j->>'active_household_id')::uuid from left_a)),
  'owner', 'a new default one of her own');

select pg_temp.login('c0000000-0000-4000-8000-00000000000b');
select set_config('test.managed', (select (public.create_managed_profile('Léo', current_setting('test.hh_a')::uuid)).id::text), true);
select is((public.remove_household_member(current_setting('test.managed')::uuid))->>'member_id', current_setting('test.managed'), 'the owner removes a managed profile');
select throws_ok(format('select public.leave_household(%L)', current_setting('test.hh_c')), 'PT404', 'household_not_found', 'one cannot leave a library one is not in');
select is((public.delete_household(current_setting('test.hh_a')::uuid))->>'active_household_id', current_setting('test.hh_b'), 'Bob deletes the library and is back in his own');
select pg_temp.logout();
select is((select count(*) from public.households where id = current_setting('test.hh_a')::uuid), 0::bigint, 'it is gone with its books');

select pg_temp.login('c0000000-0000-4000-8000-00000000000c');
create temporary table left_c as select public.leave_household(current_setting('test.hh_c')::uuid) as j;
grant select on left_c to authenticated;
select is((select j->>'household_deleted' from left_c), 'true', 'the last member leaving deletes the library');
select is(
  (select count(*) from public.household_members m join public.profiles p on p.active_household_id = m.household_id and p.id = m.user_id where m.user_id = 'c0000000-0000-4000-8000-00000000000c'),
  1::bigint, 'and the user still has an active library');

select * from finish();
rollback;
