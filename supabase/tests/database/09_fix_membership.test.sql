-- Phase 3 security review, membership: one owner per library, an owner's account deletion
-- promotes the oldest member, invite lookups refuse read-only transactions and serialise the
-- throttle per user. (The transfer race itself is in tests/functions/integration/races.test.ts.)
--   Library O: Olga (owner), Paul (member, joined first), Rémi (member), a managed profile.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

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

-- The error of `p_sql` run in a read-only subtransaction (rolled back), or 'no error'.
create function pg_temp.read_only_error(p_sql text) returns text
language plpgsql as $$
begin
  begin
    perform set_config('transaction_read_only', 'on', true);
    execute p_sql;
    raise exception 'no error';
  exception when others then
    return sqlerrm;
  end;
end;
$$;
grant execute on function pg_temp.read_only_error(text) to authenticated;

insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('e9000000-0000-4000-8000-00000000000a', 'olga-fix@example.com', '{"display_name": "Olga"}', 'authenticated', 'authenticated'),
  ('e9000000-0000-4000-8000-00000000000b', 'paul-fix@example.com', '{"display_name": "Paul"}', 'authenticated', 'authenticated'),
  ('e9000000-0000-4000-8000-00000000000c', 'remi-fix@example.com', '{"display_name": "Rémi"}', 'authenticated', 'authenticated');
select set_config('test.hh_o', (select active_household_id::text from public.profiles where id = 'e9000000-0000-4000-8000-00000000000a'), true);
insert into public.household_members (household_id, user_id, display_name, role, created_at) values
  (current_setting('test.hh_o')::uuid, 'e9000000-0000-4000-8000-00000000000b', 'Paul', 'member', now() - interval '2 days'),
  (current_setting('test.hh_o')::uuid, 'e9000000-0000-4000-8000-00000000000c', 'Rémi', 'member', now() - interval '1 day');
insert into public.household_members (household_id, display_name, role, is_managed, created_at)
values (current_setting('test.hh_o')::uuid, 'Zoé', 'member', true, now() - interval '3 days');

-- ---------------------------------------------------------------------------------------------
-- The transfer race: the caller is removed between the membership check and the lock
-- ---------------------------------------------------------------------------------------------
-- Simulated deterministically: the membership helper deletes the caller's row once (as a
-- concurrent removal committed at that point would), then answers as it did before.
create temporary table orig_member_fn as
  select pg_get_functiondef('private.is_household_member(uuid)'::regprocedure) as def;
create or replace function private.is_household_member(p_household_id uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $fn$
begin
  if current_setting('test.race', true) = 'on' then
    perform set_config('test.race', 'off', true);
    delete from public.household_members m
    where m.household_id = p_household_id and m.user_id = (select auth.uid());
    return true;
  end if;
  return exists (select 1 from public.household_members m
    where m.household_id = p_household_id and m.user_id = (select auth.uid()));
end;
$fn$;
create temporary table race_target as
  select id from public.household_members
  where user_id = 'e9000000-0000-4000-8000-00000000000b' and household_id = current_setting('test.hh_o')::uuid;
grant select on race_target to authenticated;
select pg_temp.login('e9000000-0000-4000-8000-00000000000c');
select set_config('test.race', 'on', true);
select throws_ok(
  format('select public.transfer_household_ownership(%L, %L)', current_setting('test.hh_o'), (select id from race_target)),
  '42501', 'not_household_owner', 'a member removed during the transfer cannot promote anyone');
select pg_temp.logout();
select set_config('test.race', 'off', true);
do $do$ begin execute (select def from orig_member_fn); end $do$;
-- Rémi is back (if the simulated removal ran) for the rest of the test.
insert into public.household_members (household_id, user_id, display_name, role, created_at)
select current_setting('test.hh_o')::uuid, 'e9000000-0000-4000-8000-00000000000c', 'Rémi', 'member', now() - interval '1 day'
where not exists (select 1 from public.household_members
  where household_id = current_setting('test.hh_o')::uuid and user_id = 'e9000000-0000-4000-8000-00000000000c');
update public.household_members set role = 'member'
where household_id = current_setting('test.hh_o')::uuid and user_id <> 'e9000000-0000-4000-8000-00000000000a';

-- ---------------------------------------------------------------------------------------------
-- One owner per library
-- ---------------------------------------------------------------------------------------------
select throws_ok(
  format($$update public.household_members set role = 'owner' where household_id = %L and user_id = 'e9000000-0000-4000-8000-00000000000c'$$, current_setting('test.hh_o')),
  '23505', null, 'a library cannot have two owners');
select pg_temp.login('e9000000-0000-4000-8000-00000000000a');
select is(
  (public.transfer_household_ownership(current_setting('test.hh_o')::uuid,
    (select id from public.household_members where user_id = 'e9000000-0000-4000-8000-00000000000c' and household_id = current_setting('test.hh_o')::uuid)))->>'household_id',
  current_setting('test.hh_o'), 'the transfer still works with the one-owner index');
select pg_temp.login('e9000000-0000-4000-8000-00000000000c');
select is(
  (public.transfer_household_ownership(current_setting('test.hh_o')::uuid,
    (select id from public.household_members where user_id = 'e9000000-0000-4000-8000-00000000000a' and household_id = current_setting('test.hh_o')::uuid)))->>'household_id',
  current_setting('test.hh_o'), 'and back');
select pg_temp.login('e9000000-0000-4000-8000-00000000000b');
select throws_ok(
  format('select public.transfer_household_ownership(%L, %L)', current_setting('test.hh_o'),
    (select id from public.household_members where user_id = 'e9000000-0000-4000-8000-00000000000b' and household_id = current_setting('test.hh_o')::uuid)),
  '42501', 'not_household_owner', 'a member cannot transfer the ownership');

-- ---------------------------------------------------------------------------------------------
-- The owner's account is deleted: the oldest member with an account becomes the owner
-- ---------------------------------------------------------------------------------------------
select pg_temp.logout();
delete from auth.users where id = 'e9000000-0000-4000-8000-00000000000a';
select is(
  (select display_name from public.household_members where household_id = current_setting('test.hh_o')::uuid and role = 'owner'),
  'Paul', 'the oldest member with an account (not the managed profile) is promoted');
select is(
  (select count(*) from public.household_members where household_id = current_setting('test.hh_o')::uuid and role = 'owner'),
  1::bigint, 'one owner only');
select pg_temp.login('e9000000-0000-4000-8000-00000000000b');
select is(
  (public.remove_household_member((select id from public.household_members where user_id = 'e9000000-0000-4000-8000-00000000000c' and household_id = current_setting('test.hh_o')::uuid)))->>'household_id',
  current_setting('test.hh_o'), 'the new owner manages the library');

-- ---------------------------------------------------------------------------------------------
-- Invite lookups: never in a read-only transaction (GET /rpc), throttle serialised per user
-- ---------------------------------------------------------------------------------------------
create temporary table inv as select public.create_household_invite() as j;
grant select on inv to authenticated;
select pg_temp.login('e9000000-0000-4000-8000-00000000000c');
select is(pg_temp.read_only_error('select public.preview_invite(''ZZZZZZZZZZ'')'), 'read_only_transaction',
  'a miss in a read-only transaction is refused explicitly');
select is(pg_temp.read_only_error(format('select public.preview_invite(%L)', (select j->>'code' from inv))), 'read_only_transaction',
  'and so is a hit: a GET cannot probe codes without being counted');
select is(pg_temp.read_only_error(format('select public.accept_invite(%L)', (select j->>'code' from inv))), 'read_only_transaction',
  'accept_invite too');
select is((select public.preview_invite('ZZZZZZZZZZ')->>'message'), 'invite_not_found', 'a miss in a normal call is answered and counted');
select ok(
  exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted),
  'the throttle holds a per-user advisory lock until the end of the transaction');

select * from finish();
rollback;
