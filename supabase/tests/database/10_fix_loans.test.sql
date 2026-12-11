-- Phase 3 security review, loans: offers of a member who left, accepting into the lending
-- library, who is told about a return.
--   Library L: Lou (owner), Max (member). Nina (library N) is a friend of both.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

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
  ('e1000000-0000-4000-8000-00000000000a', 'lou-fix@example.com', '{"display_name": "Lou"}', 'authenticated', 'authenticated'),
  ('e1000000-0000-4000-8000-00000000000b', 'max-fix@example.com', '{"display_name": "Max"}', 'authenticated', 'authenticated'),
  ('e1000000-0000-4000-8000-00000000000c', 'nina-fix@example.com', '{"display_name": "Nina"}', 'authenticated', 'authenticated'),
  ('e1000000-0000-4000-8000-00000000000d', 'oscar-fix@example.com', '{"display_name": "Oscar"}', 'authenticated', 'authenticated');
select set_config('test.hh_l', (select active_household_id::text from public.profiles where id = 'e1000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_n', (select active_household_id::text from public.profiles where id = 'e1000000-0000-4000-8000-00000000000c'), true);
insert into public.household_members (household_id, user_id, display_name, role)
values (current_setting('test.hh_l')::uuid, 'e1000000-0000-4000-8000-00000000000b', 'Max', 'member');
insert into public.household_members (household_id, user_id, display_name, role)
values (current_setting('test.hh_n')::uuid, 'e1000000-0000-4000-8000-00000000000d', 'Oscar', 'member');
select set_config('test.max_member', (select id::text from public.household_members where user_id = 'e1000000-0000-4000-8000-00000000000b' and household_id = current_setting('test.hh_l')::uuid), true);
insert into public.friendships (user_a, user_b, status) values
  ('e1000000-0000-4000-8000-00000000000a', 'e1000000-0000-4000-8000-00000000000c', 'accepted'),
  ('e1000000-0000-4000-8000-00000000000b', 'e1000000-0000-4000-8000-00000000000c', 'accepted');

-- Max lends three books of library L: one directly to Nina (pending), one by invite (pending),
-- one already accepted by Nina (active). He also created a household invite.
select pg_temp.login('e1000000-0000-4000-8000-00000000000b');
select set_config('test.c1', (select (public.add_copy(p_title => 'Bel-Ami', p_household_id => current_setting('test.hh_l')::uuid)).id::text), true);
select set_config('test.c2', (select (public.add_copy(p_title => 'Le Horla', p_household_id => current_setting('test.hh_l')::uuid)).id::text), true);
select set_config('test.c3', (select (public.add_copy(p_title => 'Boule de suif', p_household_id => current_setting('test.hh_l')::uuid)).id::text), true);
select set_config('test.l1', (select public.lend_copy(current_setting('test.c1')::uuid, 'loan', 'e1000000-0000-4000-8000-00000000000c')->'loan'->>'id'), true);
create temporary table inv2 as select public.lend_copy(current_setting('test.c2')::uuid, 'loan') as j;
select set_config('test.l3', (select public.lend_copy(current_setting('test.c3')::uuid, 'loan', 'e1000000-0000-4000-8000-00000000000c')->'loan'->>'id'), true);
create temporary table hinv as select public.create_household_invite(current_setting('test.hh_l')::uuid) as j;
grant select on inv2, hinv to authenticated;
select pg_temp.login('e1000000-0000-4000-8000-00000000000c');
select public.respond_to_loan(current_setting('test.l3')::uuid, true);

-- ---------------------------------------------------------------------------------------------
-- 7. Accepting into the lending library is refused
-- ---------------------------------------------------------------------------------------------
-- Nina joins library L (as a reader of both libraries) for this check only.
select pg_temp.logout();
insert into public.household_members (household_id, user_id, display_name, role)
values (current_setting('test.hh_l')::uuid, 'e1000000-0000-4000-8000-00000000000c', 'Nina', 'member');
select pg_temp.login('e1000000-0000-4000-8000-00000000000c');
select throws_ok(
  format('select public.respond_to_loan(%L, true, %L)', current_setting('test.l1'), current_setting('test.hh_l')),
  '22023', 'own_invite', 'a loan cannot be accepted into the library it comes from');
select pg_temp.logout();
delete from public.household_members where household_id = current_setting('test.hh_l')::uuid and user_id = 'e1000000-0000-4000-8000-00000000000c';

-- ---------------------------------------------------------------------------------------------
-- 3. Max is removed: his pending offers and invites stop working, the active loan stays
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('e1000000-0000-4000-8000-00000000000a');
select public.remove_household_member(current_setting('test.max_member')::uuid);
select pg_temp.logout();
select is((select status from public.loans where id = current_setting('test.l1')::uuid), 'cancelled', 'his pending loan to a friend is cancelled');
select is((select status from public.loans where id = (select (j->'loan'->>'id')::uuid from inv2)), 'cancelled', 'his pending loan by invite is cancelled');
select ok((select revoked_at is not null from public.invites where id = (select (j->'invite'->>'id')::uuid from inv2)), 'its invite is revoked');
select ok((select revoked_at is not null from public.invites where id = (select (j->>'id')::uuid from hinv)), 'his household invite is revoked');
select is((select status from public.loans where id = current_setting('test.l3')::uuid), 'active', 'the active loan stays with the library');

-- Even if the cleanup had been missed, the RPCs check the creator's membership.
update public.loans set status = 'pending', ended_at = null, ended_by = null where id = current_setting('test.l1')::uuid;
update public.invites set revoked_at = null where id in ((select (j->'invite'->>'id')::uuid from inv2), (select (j->>'id')::uuid from hinv));
update public.loans set status = 'pending', ended_at = null, ended_by = null where id = (select (j->'loan'->>'id')::uuid from inv2);
select pg_temp.login('e1000000-0000-4000-8000-00000000000c');
select throws_ok(
  format('select public.respond_to_loan(%L, true)', current_setting('test.l1')),
  'PT409', 'invalid_loan_state', 'respond_to_loan: the lender left the library');
select throws_ok(
  format('select public.accept_invite(%L)', (select j->'invite'->>'code' from inv2)),
  'PT410', 'invite_revoked', 'accept_invite (loan): the lender left the library');
select throws_ok(
  format('select public.accept_invite(%L)', (select j->>'code' from hinv)),
  'PT410', 'invite_revoked', 'accept_invite (household): the inviter left the library');

-- ---------------------------------------------------------------------------------------------
-- 3 + 8. Returns: the other side is told; the lender side is the owner once Max left
-- ---------------------------------------------------------------------------------------------
select public.return_loan(current_setting('test.l3')::uuid);
select pg_temp.logout();
select is((select count(*) from public.notifications where type = 'loan_returned' and user_id = 'e1000000-0000-4000-8000-00000000000a'), 1::bigint,
  'the borrower returned it: the library''s owner is told (the lender left)');
select is((select count(*) from public.notifications where type = 'loan_returned' and user_id = 'e1000000-0000-4000-8000-00000000000b'), 0::bigint,
  'not the former member');

-- Lou lends to Nina and marks it returned herself: Nina is told, not Lou.
update public.loans set status = 'cancelled' where id in (current_setting('test.l1')::uuid, (select (j->'loan'->>'id')::uuid from inv2));
select pg_temp.login('e1000000-0000-4000-8000-00000000000a');
select set_config('test.l4', (select public.lend_copy(current_setting('test.c1')::uuid, 'loan', 'e1000000-0000-4000-8000-00000000000c')->'loan'->>'id'), true);
select pg_temp.login('e1000000-0000-4000-8000-00000000000c');
select public.respond_to_loan(current_setting('test.l4')::uuid, true);
select pg_temp.login('e1000000-0000-4000-8000-00000000000a');
select public.return_loan(current_setting('test.l4')::uuid);
select pg_temp.logout();
select is((select count(*) from public.notifications where type = 'loan_returned' and user_id = 'e1000000-0000-4000-8000-00000000000c'), 1::bigint,
  'the lender marked it returned: the borrower is told');
select is((select count(*) from public.notifications where type = 'loan_returned' and user_id = 'e1000000-0000-4000-8000-00000000000a'), 1::bigint,
  'and the lender is not told about her own action');

-- Lou lends to Nina again; Oscar (Nina's library) marks it returned: Lou is told, not Nina.
select pg_temp.login('e1000000-0000-4000-8000-00000000000a');
select set_config('test.l5', (select public.lend_copy(current_setting('test.c1')::uuid, 'loan', 'e1000000-0000-4000-8000-00000000000c')->'loan'->>'id'), true);
select pg_temp.login('e1000000-0000-4000-8000-00000000000c');
select public.respond_to_loan(current_setting('test.l5')::uuid, true, current_setting('test.hh_n')::uuid);
select pg_temp.login('e1000000-0000-4000-8000-00000000000d');
select public.return_loan(current_setting('test.l5')::uuid);
select pg_temp.logout();
select is((select count(*) from public.notifications where type = 'loan_returned' and user_id = 'e1000000-0000-4000-8000-00000000000a' and payload->>'loan_id' = current_setting('test.l5')), 1::bigint,
  'a member of the borrowing library marked it returned: the lender is told');
select is((select count(*) from public.notifications where type = 'loan_returned' and user_id = 'e1000000-0000-4000-8000-00000000000c' and payload->>'loan_id' = current_setting('test.l5')), 0::bigint,
  'not the borrower, who is on the same side');

select * from finish();
rollback;
