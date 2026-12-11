-- Phase 4: search by name (opt-out, throttle) and the friend request state machine.
--   Anna, Bruno, Chloé (not discoverable), Élodie; names carry "Qwz" to stay apart from other data.
begin;
create extension if not exists pgtap with schema extensions;
select plan(35);

create function pg_temp.login(p_user_id uuid) returns void
language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
end;
$$;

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
  ('f1000000-0000-4000-8000-00000000000a', 'anna-s@example.com', '{"display_name": "Qwzanna Martin"}', 'authenticated', 'authenticated'),
  ('f1000000-0000-4000-8000-00000000000b', 'bruno-s@example.com', '{"display_name": "Qwzbruno"}', 'authenticated', 'authenticated'),
  ('f1000000-0000-4000-8000-00000000000c', 'chloe-s@example.com', '{"display_name": "Qwzchloé"}', 'authenticated', 'authenticated'),
  ('f1000000-0000-4000-8000-00000000000d', 'elodie-s@example.com', '{"display_name": "Élodie Qwzdupré"}', 'authenticated', 'authenticated');
update public.profiles set discoverable = false where id = 'f1000000-0000-4000-8000-00000000000c';

-- ---------------------------------------------------------------------------------------------
-- Search
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('f1000000-0000-4000-8000-00000000000a');
select is(
  (select jsonb_agg(r->>'display_name' order by r->>'display_name') from jsonb_array_elements(public.search_people('qwz')) r),
  '["Élodie Qwzdupré", "Qwzbruno"]'::jsonb,
  'search: word prefixes, never myself, never a person who opted out');
select is((select jsonb_array_length(public.search_people('QWZDUPRE'))), 1, 'case and accents ignored, any word of the name');
select is((select public.search_people('qwzbr')->0->>'relation'), 'none', 'the relation is given');
select is((select array(select jsonb_object_keys(public.search_people('qwzbr')->0) order by 1)),
  array['avatar_url', 'display_name', 'relation', 'user_id'], 'only the user id, name, avatar and relation');
select throws_ok($$select public.search_people(' qw ')$$, '22023', 'invalid_query', 'at least three letters');
select is((select jsonb_array_length(public.search_people('%%qwz'))), 0, 'wildcards are matched literally');
select is((select jsonb_array_length(public.search_people('qw%z'))), 0, 'a wildcard matches itself only');
select is(pg_temp.read_only_error($$select public.search_people('qwzbruno')$$), 'read_only_transaction', 'search refuses a read-only transaction (GET)');

-- ---------------------------------------------------------------------------------------------
-- Requests
-- ---------------------------------------------------------------------------------------------
select is((select public.send_friend_request('f1000000-0000-4000-8000-00000000000b')->>'relation'), 'request_sent', 'Anna asks Bruno');
select is((select public.send_friend_request('f1000000-0000-4000-8000-00000000000b')->>'relation'), 'request_sent', 'asking again changes nothing');
select is((select public.my_friend_requests()->'outgoing'->0->>'display_name'), 'Qwzbruno', 'listed as outgoing');
select throws_ok($$select public.send_friend_request('f1000000-0000-4000-8000-00000000000c')$$, 'PT404', 'user_not_found', 'a person who opted out cannot be asked');
select throws_ok($$select public.send_friend_request('f1000000-0000-4000-8000-00000000000a')$$, '22023', 'invalid_recipient', 'nor myself');
select is((select count(*)::int from public.friendships where status = 'accepted' and 'f1000000-0000-4000-8000-00000000000a' in (user_a, user_b)), 0, 'a request is not a friendship');

select pg_temp.login('f1000000-0000-4000-8000-00000000000b');
select is((select public.my_friend_requests()->'incoming'->0->>'display_name'), 'Qwzanna Martin', 'Bruno sees it as incoming');
select is((select payload->>'from_name' from public.notifications where type = 'friend_request'), 'Qwzanna Martin', 'and was notified');
select is((select public.search_people('qwzanna')->0->>'relation'), 'request_received', 'search shows the pending request');
select is((select public.respond_to_friend_request('f1000000-0000-4000-8000-00000000000a', true)->>'relation'), 'friend', 'Bruno accepts');
select is((select public.respond_to_friend_request('f1000000-0000-4000-8000-00000000000a', true)->>'relation'), 'friend', 'accepting again changes nothing');
select is((select jsonb_array_length(public.my_friends())), 1, 'they are friends');

select pg_temp.login('f1000000-0000-4000-8000-00000000000a');
select is((select payload->>'by_name' from public.notifications where type = 'friend_accepted'), 'Qwzbruno', 'Anna is told');
select is((select jsonb_array_length(public.my_friend_requests()->'outgoing')), 0, 'no request left');

-- Crossed requests: asking someone who already asked me accepts theirs.
select pg_temp.login('f1000000-0000-4000-8000-00000000000d');
select public.send_friend_request('f1000000-0000-4000-8000-00000000000a');
select pg_temp.login('f1000000-0000-4000-8000-00000000000a');
select is((select public.send_friend_request('f1000000-0000-4000-8000-00000000000d')->>'relation'), 'friend', 'crossed requests make friends');

-- Cancel and decline.
select pg_temp.login('f1000000-0000-4000-8000-00000000000b');
select public.send_friend_request('f1000000-0000-4000-8000-00000000000d');
select ok((select public.cancel_friend_request('f1000000-0000-4000-8000-00000000000d')), 'Bruno withdraws his request to Élodie');
select ok(not (select public.cancel_friend_request('f1000000-0000-4000-8000-00000000000d')), 'withdrawing twice is a no-op');
select throws_ok($$select public.send_friend_request('f1000000-0000-4000-8000-00000000000d')$$, 'PT429', 'too_many_attempts', 'a withdrawn request cannot be sent again within 24 hours');
reset role;
update private.friend_request_cancels set at = now() - interval '25 hours';
select pg_temp.login('f1000000-0000-4000-8000-00000000000b');
select public.send_friend_request('f1000000-0000-4000-8000-00000000000d');
select pg_temp.login('f1000000-0000-4000-8000-00000000000d');
select is((select public.respond_to_friend_request('f1000000-0000-4000-8000-00000000000b', false)->>'relation'), 'none', 'Élodie declines');
select throws_ok($$select public.respond_to_friend_request('f1000000-0000-4000-8000-00000000000c', true)$$, 'PT404', 'friend_request_not_found', 'no request to answer');
select pg_temp.login('f1000000-0000-4000-8000-00000000000b');
select throws_ok($$select public.send_friend_request('f1000000-0000-4000-8000-00000000000d')$$, 'PT429', 'too_many_attempts', 'a declined request cannot be sent again soon');

-- A person who opted out is found by their friends, and can be asked by a library co-member.
reset role;
update public.profiles set discoverable = false where id = 'f1000000-0000-4000-8000-00000000000b';
select pg_temp.login('f1000000-0000-4000-8000-00000000000a');
select is((select public.search_people('qwzbruno')->0->>'relation'), 'friend', 'friends still find a person who opted out');
reset role;
insert into public.household_members (household_id, user_id, display_name)
values ((select active_household_id from public.profiles where id = 'f1000000-0000-4000-8000-00000000000d'), 'f1000000-0000-4000-8000-00000000000c', 'Qwzchloé');
select pg_temp.login('f1000000-0000-4000-8000-00000000000d');
select is((select public.send_friend_request('f1000000-0000-4000-8000-00000000000c')->>'relation'), 'request_sent', 'a co-member can ask a person who opted out');

-- Unfriending.
select pg_temp.login('f1000000-0000-4000-8000-00000000000a');
select ok((select public.remove_friend('f1000000-0000-4000-8000-00000000000b')), 'Anna removes Bruno');
select is((select jsonb_array_length(public.my_friends())), 1, 'one friend left (Élodie)');

-- ---------------------------------------------------------------------------------------------
-- Throttles
-- ---------------------------------------------------------------------------------------------
-- Anna searched 7 times above.
select public.search_people('qwz') from generate_series(1, 53);
select throws_ok($$select public.search_people('qwz')$$, 'PT429', 'too_many_attempts', 'search: 60 per 10 minutes');
reset role;
update public.profiles set discoverable = true where id = 'f1000000-0000-4000-8000-00000000000b';
insert into private.rate_events (user_id, action)
select 'f1000000-0000-4000-8000-00000000000d', 'friend_request' from generate_series(1, 19);
select pg_temp.login('f1000000-0000-4000-8000-00000000000d');
select throws_ok($$select public.send_friend_request('f1000000-0000-4000-8000-00000000000b')$$, 'PT429', 'too_many_attempts', 'requests: 20 per day');

select * from finish();
rollback;
