-- Phase 3 security review, finding 9: lender-internal fields reached the borrower's library (the
-- borrower's tenant token matched the lender's whole document: location, read statuses, rating,
-- household id), and `copies_borrower_select` let the borrower read the whole copy row.
--
-- Two documents per lent copy now:
--   - owner document (`doc_kind` 'owner', id = copy id): as before, with `copy_id` (= id), and
--     without `borrower_household_id`;
--   - borrower document (`doc_kind` 'borrower', id = the active loan's id, a uuid), only while a
--     loan to a library is active: `copy_id`, `borrower_household_id`, `lender_name`,
--     `owner_library_name`, the loan fields and the book fields. No `household_id`, `location`,
--     read arrays, `rating_avg` or `borrower_name`.
-- The tenant filter is unchanged (`household_id IN [...] OR borrower_household_id IN [...]`): the
-- borrower matches only the borrower document. The outbox stays keyed by copy: the drain rebuilds
-- every document of a claimed copy and deletes the copy's borrower documents first (filter
-- `copy_id IN [...] AND doc_kind = "borrower"`), so a returned / cancelled / given / deleted copy
-- loses its borrower document. `copy_id` and `doc_kind` are filterable (`pnpm ingest setup`).
--
-- The borrower reads a borrowed copy through `borrowed_copy(p_copy_id)` (no location, no ids of
-- the lending library's members), `my_loans`, `copy_provenance` and `copy_borrowers`.

-- ---------------------------------------------------------------------------------------------
-- Documents
-- ---------------------------------------------------------------------------------------------

create or replace function private.library_document(p_copy_id uuid) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id,
    'copy_id', c.id,
    'doc_kind', 'owner',
    'household_id', c.household_id,
    'work_key', c.work_key,
    'ol_work_id', c.ol_work_id,
    'isbn', c.isbn,
    'title', c.title_snapshot,
    'authors', to_jsonb(c.authors_snapshot),
    'cover_url', c.cover_url_snapshot,
    'status', c.status,
    'location', c.location,
    'added_via', c.added_via,
    'created_at', floor(extract(epoch from c.created_at))::bigint,
    'read_by', coalesce(statuses.read_by, '[]'::jsonb),
    'reading_by', coalesce(statuses.reading_by, '[]'::jsonb),
    'to_read_by', coalesce(statuses.to_read_by, '[]'::jsonb),
    'rating_avg', ratings.rating_avg,
    'borrower_name', case when l.id is not null
      then coalesce(l.to_name, private.profile_name(l.to_user_id)) end,
    'owner_library_name', private.household_name(c.household_id),
    'loan_id', l.id,
    'loan_type', l.type,
    'loan_status', l.status,
    'lender_name', case when l.id is not null then private.profile_name(l.created_by) end,
    'loan_started_at', case when l.status = 'active'
      then floor(extract(epoch from l.started_at))::bigint end,
    'loan_due_date', l.due_date::text
  )
  from public.copies c
  left join lateral (
    select
      jsonb_agg(r.member_id order by r.member_id) filter (where r.status = 'read') as read_by,
      jsonb_agg(r.member_id order by r.member_id) filter (where r.status = 'reading') as reading_by,
      jsonb_agg(r.member_id order by r.member_id) filter (where r.status = 'to_read') as to_read_by
    from public.reads r
    join public.household_members m on m.id = r.member_id
    where m.household_id = c.household_id and r.work_key = c.work_key
  ) statuses on true
  left join lateral (
    -- Private reviews are not shared with the household, not even as an average.
    select round(avg(v.rating), 2)::float8 as rating_avg
    from public.reviews v
    join public.household_members m on m.id = v.member_id
    where m.household_id = c.household_id
      and v.work_key = c.work_key
      and v.rating is not null
      and v.visibility <> 'private'
  ) ratings on true
  left join lateral (
    select ol.* from public.loans ol
    where ol.copy_id = c.id and ol.status in ('pending', 'active')
    limit 1
  ) l on true
  where c.id = p_copy_id;
$$;

-- The borrower document of a copy (its active loan to a library), or null.
create function private.library_borrower_document(p_copy_id uuid) returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', l.id,
    'copy_id', c.id,
    'doc_kind', 'borrower',
    'borrower_household_id', l.to_household_id,
    'work_key', c.work_key,
    'ol_work_id', c.ol_work_id,
    'isbn', c.isbn,
    'title', c.title_snapshot,
    'authors', to_jsonb(c.authors_snapshot),
    'cover_url', c.cover_url_snapshot,
    'status', c.status,
    'added_via', 'loan_in',
    -- When it arrived in the borrower's library.
    'created_at', floor(extract(epoch from l.started_at))::bigint,
    'owner_library_name', private.household_name(c.household_id),
    'lender_name', private.profile_name(l.created_by),
    'loan_id', l.id,
    'loan_type', l.type,
    'loan_status', l.status,
    'loan_started_at', floor(extract(epoch from l.started_at))::bigint,
    'loan_due_date', l.due_date::text
  )
  from public.copies c
  join public.loans l on l.copy_id = c.id and l.status = 'active' and l.to_household_id is not null
  where c.id = p_copy_id
  limit 1;
$$;

-- Every document of the given copies (owner, then borrower), with the build error of a copy if
-- any (one row with `error`, no document).
create or replace function private.library_document_rows(p_copy_ids uuid[])
returns table (copy_id uuid, document jsonb, error text)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_copy_id uuid;
  v_owner jsonb;
  v_borrower jsonb;
begin
  for v_copy_id in
    select c.id from public.copies c where c.id = any(p_copy_ids) order by c.id
  loop
    copy_id := v_copy_id;
    begin
      v_owner := private.library_document(v_copy_id);
      v_borrower := private.library_borrower_document(v_copy_id);
    exception when others then
      document := null;
      error := 'build_failed:' || sqlstate;
      return next;
      continue;
    end;
    error := null;
    document := v_owner;
    return next;
    if v_borrower is not null then
      document := v_borrower;
      return next;
    end if;
  end loop;
end;
$$;

revoke all on function private.library_borrower_document(uuid) from public;
grant execute on function private.library_borrower_document(uuid) to authenticated, service_role;

-- Same contract as before: the (owner) documents of the given copies the caller can see.
create or replace function public.library_documents(p_copy_ids uuid[]) returns setof jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select r.document
  from private.library_document_rows(p_copy_ids) r
  where r.document is not null and r.document ->> 'doc_kind' = 'owner'
  order by r.copy_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- The borrower no longer reads the copy row
-- ---------------------------------------------------------------------------------------------

drop policy copies_borrower_select on public.copies;

-- A copy borrowed by the caller (or one of the caller's libraries): book fields, the lending
-- library's name, the lender's name and the loan (LoanSchema). No location, no member ids.
create function public.borrowed_copy(p_copy_id uuid) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_copy public.copies;
  v_loan public.loans;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select * into v_loan from public.loans l
  where l.copy_id = p_copy_id and l.status = 'active'
    and (l.to_user_id = v_me or l.to_household_id = any(private.my_household_ids()))
  limit 1;
  if not found then
    raise exception 'copy_not_found' using errcode = 'PT404';
  end if;
  select * into v_copy from public.copies c where c.id = p_copy_id;
  return jsonb_build_object(
    'id', v_copy.id,
    'work_key', v_copy.work_key,
    'ol_work_id', v_copy.ol_work_id,
    'ol_edition_id', v_copy.ol_edition_id,
    'isbn', v_copy.isbn,
    'title', v_copy.title_snapshot,
    'authors', to_jsonb(v_copy.authors_snapshot),
    'cover_url', v_copy.cover_url_snapshot,
    'status', v_copy.status,
    'owner_library_name', private.household_name(v_copy.household_id),
    'lender_name', private.profile_name(v_loan.created_by),
    'loan', private.loan_json(v_loan, v_me)
  );
end;
$$;

revoke all on function public.borrowed_copy(uuid) from public, anon;
grant execute on function public.borrowed_copy(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Re-index every copy (new fields, borrower documents)
-- ---------------------------------------------------------------------------------------------

insert into private.library_outbox (copy_id, household_id)
select c.id, c.household_id from public.copies c;
