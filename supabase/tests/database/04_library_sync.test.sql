-- The library sync outbox: enqueue triggers, wake-up through pg_net, claims and leases.
begin;
create extension if not exists pgtap with schema extensions;
select plan(18);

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

delete from private.library_outbox;
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('a0000000-0000-4000-8000-00000000000a', 'alice@example.com', '{"display_name": "Alice"}', 'authenticated', 'authenticated');
select set_config('test.hh', (select active_household_id::text from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'), true);
select set_config('test.alice', (select id::text from public.household_members where user_id = 'a0000000-0000-4000-8000-00000000000a'), true);
select set_config('test.requests_before', (select count(*)::text from net.http_request_queue), true);

select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select set_config('test.copy1', (select (public.add_copy(p_title => 'Le Petit Prince', p_ol_work_id => 'OL45883W')).id::text), true);
select set_config('test.copy2', (select (public.add_copy(p_title => 'Vol de nuit', p_ol_work_id => 'OL45884W')).id::text), true);
select set_config('test.copy3', (select (public.add_copy(p_title => 'Le Petit Prince (poche)', p_ol_work_id => 'OL45883W')).id::text), true);
select pg_temp.logout();

select is(
  (select count(distinct copy_id)::int from private.library_outbox), 3,
  'inserting copies enqueues them'
);
select is(
  (select count(*)::int from private.library_outbox where household_id = current_setting('test.hh')::uuid), 3,
  'outbox rows carry the household of the copy'
);
select is(
  (select count(*)::int - current_setting('test.requests_before')::int from net.http_request_queue), 1,
  'the outbox wakes sync-library once per transaction'
);
select ok(
  (select q.url = (select decrypted_secret collate "default" from vault.decrypted_secrets where name = 'library_sync_url')
      and q.headers ->> 'x-sync-secret' = (select decrypted_secret collate "default" from vault.decrypted_secrets where name = 'library_sync_secret')
   from net.http_request_queue q order by q.id desc limit 1),
  'the wake-up uses the URL and the secret stored in Vault'
);

-- A reading status enqueues every copy of the work in the household.
delete from private.library_outbox;
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
select public.set_read_status(current_setting('test.alice')::uuid, 'ol:OL45883W', 'read');
select pg_temp.logout();
select results_eq(
  $$ select distinct copy_id from private.library_outbox order by copy_id $$,
  $$ select unnest(array[current_setting('test.copy1')::uuid, current_setting('test.copy3')::uuid]) order by 1 $$,
  'a reading status enqueues the copies of that work only'
);

-- Claims.
select set_config('test.claim1', (select claim_id::text from public.sync_library_claim(10, 60)), true);
select is(
  (select count(*)::int from private.library_outbox where claim_id = current_setting('test.claim1')::uuid),
  2, 'a claim takes every row of the claimed copies'
);
select is(
  (select copy_ids from public.sync_library_claim(10, 60)), '{}'::uuid[],
  'a second drain gets nothing while the lease is live'
);

-- A new change of a claimed copy waits for the claim to finish.
update public.copies set location = 'Salon' where id = current_setting('test.copy1')::uuid;
update public.copies set location = 'Bureau' where id = current_setting('test.copy2')::uuid;
select is(
  (select copy_ids from public.sync_library_claim(10, 60)),
  array[current_setting('test.copy2')::uuid],
  'a copy held by a live claim is not claimed again, others are'
);
select is(public.sync_library_pending(array[current_setting('test.hh')::uuid]), 4, 'pending counts unacknowledged rows of a household');
select is(public.sync_library_ack(current_setting('test.claim1')::uuid), 2, 'ack deletes the rows of the claim');
select is(
  (select copy_ids from public.sync_library_claim(10, 60)),
  array[current_setting('test.copy1')::uuid],
  'after the ack, the newer change of the copy can be claimed'
);

-- An expired lease is claimable again (a drain that crashed).
update private.library_outbox set claimed_until = now() - interval '1 second';
select is(
  (select cardinality(copy_ids) from public.sync_library_claim(10, 60)), 2,
  'rows of an expired lease are claimed again'
);
select is(public.sync_library_ack(gen_random_uuid()), 0, 'acking an unknown claim is harmless');

-- Deletions are enqueued with the household of the deleted copy.
delete from private.library_outbox;
select pg_temp.login('a0000000-0000-4000-8000-00000000000a');
delete from public.copies where id = current_setting('test.copy2')::uuid;
select pg_temp.logout();
select results_eq(
  $$ select copy_id, household_id from private.library_outbox $$,
  $$ values (current_setting('test.copy2')::uuid, current_setting('test.hh')::uuid) $$,
  'deleting a copy enqueues it'
);
select is_empty(
  $$ select public.library_documents(array[current_setting('test.copy2')::uuid]) $$,
  'a deleted copy has no document (the drain deletes it from the index)'
);

-- Document shape.
select results_eq(
  $$ select d ->> 'id', d ->> 'household_id', d ->> 'work_key', d ->> 'ol_work_id', d ->> 'title',
            d -> 'authors', d ->> 'status', d -> 'rating_avg', d -> 'borrower_name', jsonb_typeof(d -> 'created_at')
     from public.library_documents(array[current_setting('test.copy1')::uuid]) d $$,
  $$ values (current_setting('test.copy1'), current_setting('test.hh'), 'ol:OL45883W', 'OL45883W', 'Le Petit Prince',
             '[]'::jsonb, 'home', 'null'::jsonb, 'null'::jsonb, 'number') $$,
  'library document of a catalogue copy'
);
insert into public.reviews (member_id, work_key, rating) values (current_setting('test.alice')::uuid, 'ol:OL45883W', 4);
select is(
  (select (d ->> 'rating_avg')::numeric from public.library_documents(array[current_setting('test.copy1')::uuid]) d),
  4.00, 'rating_avg averages the household ratings of the work'
);

-- Without Vault settings, writes still succeed and nothing is sent.
delete from vault.secrets where name = 'library_sync_url';
select set_config('test.requests_before', (select count(*)::text from net.http_request_queue), true);
select lives_ok(
  $$ insert into public.copies (household_id, ol_work_id, title_snapshot) values (current_setting('test.hh')::uuid, 'OL1W', 'Sans réveil') $$,
  'a write succeeds when the wake-up is not configured'
);

select * from finish();
rollback;
