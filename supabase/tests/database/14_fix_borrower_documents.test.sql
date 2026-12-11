-- Phase 3 security review, finding 9: a lent copy has an owner document and a borrower document;
-- the borrower's library never receives lender-internal fields, nor reads the copy row.
--   Ida (library I, lends) and Jon (library J, borrows).
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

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
  ('e5000000-0000-4000-8000-00000000000a', 'ida-fix@example.com', '{"display_name": "Ida"}', 'authenticated', 'authenticated'),
  ('e5000000-0000-4000-8000-00000000000b', 'jon-fix@example.com', '{"display_name": "Jon"}', 'authenticated', 'authenticated');
select set_config('test.hh_i', (select active_household_id::text from public.profiles where id = 'e5000000-0000-4000-8000-00000000000a'), true);
select set_config('test.hh_j', (select active_household_id::text from public.profiles where id = 'e5000000-0000-4000-8000-00000000000b'), true);
insert into public.friendships (user_a, user_b, status) values ('e5000000-0000-4000-8000-00000000000a', 'e5000000-0000-4000-8000-00000000000b', 'accepted');

select pg_temp.login('e5000000-0000-4000-8000-00000000000a');
select set_config('test.copy', (select (public.add_copy(p_title => 'Candide', p_ol_work_id => 'OL52163W', p_location => 'Chambre d''Ida')).id::text), true);
select set_config('test.me_i', (select id::text from public.household_members where user_id = 'e5000000-0000-4000-8000-00000000000a'), true);
select public.set_read_status(current_setting('test.me_i')::uuid, 'ol:OL52163W', 'read');
select set_config('test.loan', (select public.lend_copy(current_setting('test.copy')::uuid, 'loan', 'e5000000-0000-4000-8000-00000000000b')->'loan'->>'id'), true);
select pg_temp.login('e5000000-0000-4000-8000-00000000000b');
select public.respond_to_loan(current_setting('test.loan')::uuid, true);
reset role;

create temporary table docs as
  select document from private.library_document_rows(array[current_setting('test.copy')::uuid]);

-- ---------------------------------------------------------------------------------------------
-- Documents
-- ---------------------------------------------------------------------------------------------
select is((select count(*) from docs), 2::bigint, 'a lent copy has two documents');
select is(
  (select jsonb_build_object('id', document->>'id', 'copy_id', document->>'copy_id', 'hh', document->>'household_id', 'bh', document ? 'borrower_household_id', 'bn', document->>'borrower_name')
   from docs where document->>'doc_kind' = 'owner'),
  jsonb_build_object('id', current_setting('test.copy'), 'copy_id', current_setting('test.copy'), 'hh', current_setting('test.hh_i'), 'bh', false, 'bn', 'Jon'),
  'the owner document: copy id, the lender''s library, the borrower''s name, no borrower library');
select is(
  (select jsonb_build_object('id', document->>'id', 'copy_id', document->>'copy_id', 'bh', document->>'borrower_household_id', 'lender', document->>'lender_name', 'lib', document->>'owner_library_name', 'status', document->>'loan_status')
   from docs where document->>'doc_kind' = 'borrower'),
  jsonb_build_object('id', current_setting('test.loan'), 'copy_id', current_setting('test.copy'), 'bh', current_setting('test.hh_j'), 'lender', 'Ida', 'lib', 'Bibliothèque de Ida', 'status', 'active'),
  'the borrower document: loan id, copy id, the borrower''s library, lender and library names');
select is(
  (select array_agg(k order by k) from docs, jsonb_object_keys(document) k
   where document->>'doc_kind' = 'borrower' and k in ('household_id', 'location', 'read_by', 'reading_by', 'to_read_by', 'rating_avg', 'borrower_name')),
  null, 'no lender-internal field in the borrower document');
select is((select array_agg(d->>'doc_kind') from public.library_documents(array[current_setting('test.copy')::uuid]) d), array['owner'],
  'library_documents keeps answering the owner documents only');

-- ---------------------------------------------------------------------------------------------
-- The borrower's reads
-- ---------------------------------------------------------------------------------------------
select pg_temp.login('e5000000-0000-4000-8000-00000000000b');
select is((select count(*) from public.copies where id = current_setting('test.copy')::uuid), 0::bigint, 'the borrower no longer reads the copy row');
select is(
  (select jsonb_build_object('title', j->>'title', 'lib', j->>'owner_library_name', 'lender', j->>'lender_name', 'direction', j->'loan'->>'direction', 'location', j ? 'location')
   from (select public.borrowed_copy(current_setting('test.copy')::uuid) j) x),
  '{"title": "Candide", "lib": "Bibliothèque de Ida", "lender": "Ida", "direction": "borrowed", "location": false}'::jsonb,
  'borrowed_copy: the book, the lending library, the lender and the loan, no location');
select is((select jsonb_array_length(public.my_loans()->'borrowed')), 1, 'my_loans still lists it');
select ok((select jsonb_array_length(public.copy_provenance(current_setting('test.copy')::uuid)) > 0), 'copy_provenance still answers');
select pg_temp.login('e5000000-0000-4000-8000-00000000000a');
select is((select count(*) from public.copy_borrowers(array[current_setting('test.copy')::uuid])), 1::bigint, 'copy_borrowers still answers the lender');
select pg_temp.login('e5000000-0000-4000-8000-00000000000b');
select throws_ok(format('select public.borrowed_copy(%L)', (select id from public.household_members where user_id = 'e5000000-0000-4000-8000-00000000000b')),
  'PT404', 'copy_not_found', 'borrowed_copy: only a borrowed copy');

-- ---------------------------------------------------------------------------------------------
-- Returned: the borrower document is gone, both libraries are synced
-- ---------------------------------------------------------------------------------------------
reset role;
delete from private.library_outbox where copy_id = current_setting('test.copy')::uuid;
select pg_temp.login('e5000000-0000-4000-8000-00000000000b');
select public.return_loan(current_setting('test.loan')::uuid);
reset role;
select is((select count(*) from private.library_document_rows(array[current_setting('test.copy')::uuid])), 1::bigint, 'a returned copy has its owner document only');
select is(
  (select array_agg(distinct household_id::text order by household_id::text) from private.library_outbox where copy_id = current_setting('test.copy')::uuid),
  array(select x from unnest(array[current_setting('test.hh_i'), current_setting('test.hh_j')]) x order by x), 'the copy is queued for both libraries (the drain deletes the borrower document)');
select pg_temp.login('e5000000-0000-4000-8000-00000000000b');
select throws_ok(format('select public.borrowed_copy(%L)', current_setting('test.copy')), 'PT404', 'copy_not_found', 'nor is it a borrowed copy any more');

select * from finish();
rollback;
