-- Postgres -> Meilisearch sync of the `exlibris_library` index (one document per copy).
--
-- 1. Triggers on copies, reads, reviews (and household_members deletions) write the affected
--    copy ids to `private.library_outbox`.
-- 2. A statement trigger on the outbox wakes the `sync-library` Edge Function through pg_net,
--    once per transaction. Its URL and shared secret are read from Vault
--    (`library_sync_url`, `library_sync_secret`); without them nothing is sent and the outbox
--    waits for the next drain (the app also calls the function after a write).
-- 3. The function claims rows (`sync_library_claim`), reads the documents
--    (`library_documents`), upserts or deletes them in Meilisearch, waits for the tasks, then
--    acknowledges (`sync_library_ack`). A copy claimed by one drain cannot be claimed by another
--    until it is acknowledged or its lease expires, so overlapping drains never push an older
--    state after a newer one.

create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------------------------
-- Library document
-- ---------------------------------------------------------------------------------------------

-- The `exlibris_library` documents of the given copies (missing ids are deleted copies). Runs with
-- the caller's rights: a user only gets documents of their households, the service role all.
-- Shape: LibraryDocSchema in packages/shared/src/library.ts.
create function public.library_documents(p_copy_ids uuid[]) returns setof jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', c.id,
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
    -- Phase 3: name of the current borrower.
    'borrower_name', null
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
    select round(avg(v.rating), 2)::float8 as rating_avg
    from public.reviews v
    join public.household_members m on m.id = v.member_id
    where m.household_id = c.household_id and v.work_key = c.work_key and v.rating is not null
  ) ratings on true
  where c.id = any(p_copy_ids)
  order by c.id;
$$;

revoke all on function public.library_documents(uuid[]) from public, anon;
grant execute on function public.library_documents(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Outbox
-- ---------------------------------------------------------------------------------------------

create table private.library_outbox (
  id bigint generated always as identity primary key,
  copy_id uuid not null,
  -- Household of the copy when the row was written (lets a user wait for their own rows).
  household_id uuid,
  enqueued_at timestamptz not null default now(),
  claim_id uuid,
  claimed_until timestamptz
);

create index library_outbox_copy_id_idx on private.library_outbox (copy_id);
create index library_outbox_household_id_idx on private.library_outbox (household_id);

alter table private.library_outbox enable row level security;
revoke all on private.library_outbox from public, anon, authenticated;

-- Wakes `sync-library` once per transaction that wrote to the outbox. Never fails the write.
create function private.wake_library_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if current_setting('exlibris.library_sync_woken', true) = txid_current()::text then
    return null;
  end if;
  perform set_config('exlibris.library_sync_woken', txid_current()::text, true);

  select s.decrypted_secret into v_url
  from vault.decrypted_secrets s where s.name = 'library_sync_url';
  select s.decrypted_secret into v_secret
  from vault.decrypted_secrets s where s.name = 'library_sync_secret';
  if v_url is null or v_secret is null then
    return null;
  end if;

  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('source', 'trigger'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-secret', v_secret
    ),
    timeout_milliseconds := 30000
  );
  return null;
exception when others then
  raise warning 'wake_library_sync: %', sqlerrm;
  return null;
end;
$$;

create trigger library_outbox_wake after insert on private.library_outbox
  for each statement execute function private.wake_library_sync();

-- ---------------------------------------------------------------------------------------------
-- Enqueue triggers
-- ---------------------------------------------------------------------------------------------

create function private.enqueue_copy_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    insert into private.library_outbox (copy_id, household_id) values (old.id, old.household_id);
  else
    insert into private.library_outbox (copy_id, household_id) values (new.id, new.household_id);
  end if;
  return null;
end;
$$;

create trigger copies_enqueue_sync after insert or update or delete on public.copies
  for each row execute function private.enqueue_copy_sync();

-- reads and reviews: every copy of the work in the member's household.
create function private.enqueue_member_work_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member_id uuid := case when tg_op = 'DELETE' then old.member_id else new.member_id end;
  v_work_keys text[] := case
    when tg_op = 'INSERT' then array[new.work_key]
    when tg_op = 'DELETE' then array[old.work_key]
    else array[old.work_key, new.work_key]
  end;
begin
  -- When the member itself is being deleted its row is already gone here; the
  -- household_members trigger below has enqueued its copies.
  insert into private.library_outbox (copy_id, household_id)
  select c.id, c.household_id
  from public.household_members m
  join public.copies c on c.household_id = m.household_id
  where m.id = v_member_id and c.work_key = any(v_work_keys);
  return null;
end;
$$;

create trigger reads_enqueue_sync after insert or update or delete on public.reads
  for each row execute function private.enqueue_member_work_sync();

create trigger reviews_enqueue_sync after insert or update or delete on public.reviews
  for each row execute function private.enqueue_member_work_sync();

-- A deleted member takes its reads and reviews with it (cascade).
create function private.enqueue_member_delete_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.library_outbox (copy_id, household_id)
  select c.id, c.household_id
  from public.copies c
  where c.household_id = old.household_id
    and c.work_key in (
      select r.work_key from public.reads r where r.member_id = old.id
      union
      select v.work_key from public.reviews v where v.member_id = old.id
    );
  return old;
end;
$$;

create trigger household_members_enqueue_sync before delete on public.household_members
  for each row execute function private.enqueue_member_delete_sync();

-- ---------------------------------------------------------------------------------------------
-- Drain RPCs (service role only)
-- ---------------------------------------------------------------------------------------------

-- Claims up to `p_limit` copies whose rows are not claimed by a live lease. Returns the claim
-- id and the claimed copy ids (empty array when there is nothing to do). Claims are serialised
-- by an advisory lock, so two drains never hold the same copy.
create function public.sync_library_claim(p_limit integer default 500, p_lease_seconds integer default 120)
returns table (claim_id uuid, copy_ids uuid[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim_id uuid := gen_random_uuid();
  v_copy_ids uuid[];
begin
  perform pg_advisory_xact_lock(hashtextextended('exlibris.library_outbox.claim', 0));

  select coalesce(array_agg(candidates.copy_id), '{}') into v_copy_ids
  from (
    select o.copy_id
    from private.library_outbox o
    where o.claimed_until is null or o.claimed_until <= now()
    group by o.copy_id
    having not exists (
      select 1 from private.library_outbox busy
      where busy.copy_id = o.copy_id and busy.claimed_until > now()
    )
    order by min(o.id)
    limit greatest(p_limit, 1)
  ) candidates;

  if cardinality(v_copy_ids) > 0 then
    update private.library_outbox o
    set claim_id = v_claim_id,
        claimed_until = now() + make_interval(secs => greatest(p_lease_seconds, 1))
    where o.copy_id = any(v_copy_ids)
      and (o.claimed_until is null or o.claimed_until <= now());
  end if;

  return query select v_claim_id, v_copy_ids;
end;
$$;

-- Deletes the rows of a claim once Meilisearch has applied it. Returns the number of rows.
create function public.sync_library_ack(p_claim_id uuid) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from private.library_outbox o where o.claim_id = p_claim_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Rows not yet acknowledged, for the given households (all when null).
create function public.sync_library_pending(p_household_ids uuid[] default null) returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from private.library_outbox o
  where p_household_ids is null or o.household_id = any(p_household_ids);
$$;

revoke all on function
  public.sync_library_claim(integer, integer),
  public.sync_library_ack(uuid),
  public.sync_library_pending(uuid[])
from public, anon, authenticated;

grant execute on function
  public.sync_library_claim(integer, integer),
  public.sync_library_ack(uuid),
  public.sync_library_pending(uuid[])
to service_role;
