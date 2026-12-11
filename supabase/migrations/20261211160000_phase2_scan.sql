-- Phase 2: shelf scan and photo search.
--
-- Flow (details in supabase/README.md, "Shelf scan"):
-- 1. The app creates a `scan_sessions` row, then one `scan_photos` row per photo (ids chosen by
--    the app: they are part of the Storage paths), uploads the full photo and its tiles to the
--    private `scans` bucket, and calls the `scan-shelf` Edge Function with the photo id.
-- 2. The function claims the photo (`scan_photo_claim`), runs vision + matching in the
--    background, and writes the result with `scan_photo_complete` (or `scan_photo_fail`). The
--    completion inserts the `scan_items`, flags duplicates across the session's photos and
--    copies already in the household, under a per-session lock.
-- 3. The app reviews the items (Realtime on scan_photos / scan_items, or polling) and calls
--    `commit_scan_session`, which creates the copies in one transaction.
--
-- Client writes (role `authenticated`) on the scan tables are limited by triggers to the columns
-- the app owns (the triggers are security invoker: `current_user` is the caller's role, and the
-- security definer functions below run as their owner, which the triggers let through); the server-owned columns (status, runs, match results, resolutions) are written
-- by the security definer functions below only.
--
-- Errors raised here (PostgREST maps them to HTTP errors with the message as `message`):
--   42501 (403) not_authenticated
--   PT404 (404) scan_session_not_found, scan_item_not_found (PostgREST answers the HTTP status
--               of a `PTxyz` code; Phase 1's P0002 would be a 500)
--   22023 (400) invalid_decision, invalid_decisions, title_required, photos_pending,
--               session_cancelled, invalid_scan_session_change, invalid_storage_path,
--               invalid_tiles

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- `scan_photos.tiles`: an array (at most 30) of {x, y, width, height} in fractions of the photo.
create function private.is_valid_tile_list(p_tiles jsonb) returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(p_tiles) = 'array'
    and jsonb_array_length(p_tiles) <= 30
    and not exists (
      select 1
      from jsonb_array_elements(p_tiles) t
      where jsonb_typeof(t) <> 'object'
        or jsonb_typeof(t -> 'x') <> 'number'
        or jsonb_typeof(t -> 'y') <> 'number'
        or jsonb_typeof(t -> 'width') <> 'number'
        or jsonb_typeof(t -> 'height') <> 'number'
        or (t ->> 'x')::numeric < 0
        or (t ->> 'y')::numeric < 0
        or (t ->> 'width')::numeric <= 0
        or (t ->> 'height')::numeric <= 0
        or (t ->> 'x')::numeric + (t ->> 'width')::numeric > 1.0001
        or (t ->> 'y')::numeric + (t ->> 'height')::numeric > 1.0001
    );
$$;

-- Household id of a Storage object, from the first segment of its name (`{household_id}/…`).
create function private.storage_object_household(p_name text) returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(p_name, '/', 1)::uuid
  end;
$$;

-- The caller is a member of the household that owns the Storage object.
create function private.can_access_storage_object(p_name text) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.is_household_member(private.storage_object_household(p_name)), false);
$$;

-- Comparison key of a raw text (session duplicates of unmatched items).
create function private.scan_text_key(p_value text) returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(lower(coalesce(p_value, '')), '[^[:alnum:]]+', '', 'g'), '');
$$;

-- ---------------------------------------------------------------------------------------------
-- scan_sessions
-- ---------------------------------------------------------------------------------------------

alter table public.scan_sessions
  add column location text check (location is null or char_length(location) <= 200),
  add column completed_at timestamptz;

-- Client writes: the household never changes; the status only goes to `cancelled` (the
-- functions set processing / review / completed); completed_at is server-owned.
create function private.scan_session_before_write() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.status := 'capturing';
    new.completed_at := null;
    return new;
  end if;
  if new.household_id is distinct from old.household_id then
    raise exception 'invalid_scan_session_change' using errcode = '22023';
  end if;
  if new.status is distinct from old.status
    and not (new.status = 'cancelled' and old.status <> 'completed')
  then
    raise exception 'invalid_scan_session_change' using errcode = '22023';
  end if;
  new.completed_at := old.completed_at;
  return new;
end;
$$;

create trigger scan_sessions_before_write before insert or update on public.scan_sessions
  for each row execute function private.scan_session_before_write();

-- ---------------------------------------------------------------------------------------------
-- scan_photos and their runs
-- ---------------------------------------------------------------------------------------------

alter table public.scan_photos
  -- Pixel size of the image the tiles were cut from (`computeTileGrid(...).width/height`).
  add column width integer check (width is null or width > 0),
  add column height integer check (height is null or height > 0),
  -- Tile i is `{household_id}/{session_id}/{photo_id}/tile-{i}.jpg`; empty: analysed whole.
  add column tiles jsonb not null default '[]'::jsonb,
  add column error text,
  add column attempts integer not null default 0,
  add column processing_started_at timestamptz,
  add column processed_at timestamptz,
  add column current_run_id uuid,
  add constraint scan_photos_tiles_valid check (private.is_valid_tile_list(tiles));

-- One row per processing attempt of a photo: model, tokens, latency, error (cost tracking).
create table public.scan_photo_runs (
  id uuid primary key default gen_random_uuid(),
  photo_id uuid not null references public.scan_photos (id) on delete cascade,
  session_id uuid not null references public.scan_sessions (id) on delete cascade,
  status text not null default 'running'
    check (status in ('running', 'done', 'error', 'superseded')),
  -- `openai-compatible` or `fixture`.
  provider text,
  -- Model that produced the result (the fallback when the primary failed).
  model text,
  models_tried text[] not null default '{}',
  fallback_used boolean not null default false,
  tiles_count integer not null default 0,
  vision_calls integer not null default 0,
  items_count integer,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  -- Sum of the vision calls, and wall time of the whole run.
  vision_latency_ms integer not null default 0,
  latency_ms integer,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index scan_photo_runs_photo_id_idx on public.scan_photo_runs (photo_id, started_at);
create index scan_photo_runs_session_id_idx on public.scan_photo_runs (session_id);

alter table public.scan_photos
  add constraint scan_photos_current_run_id_fkey foreign key (current_run_id)
  references public.scan_photo_runs (id) on delete set null;

-- The Storage path is derived from the ids (the function reads it with the service role, so a
-- client must not be able to point it at another household's files). Client writes cannot touch
-- the processing columns.
create function private.scan_photo_before_write() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_household_id uuid;
begin
  if tg_op = 'UPDATE' and new.session_id is distinct from old.session_id then
    raise exception 'invalid_scan_session_change' using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    select s.household_id into v_household_id from public.scan_sessions s where s.id = new.session_id;
    new.storage_path := v_household_id::text || '/' || new.session_id::text || '/' || new.id::text || '.jpg';
  else
    new.storage_path := old.storage_path;
  end if;

  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      new.status := 'uploaded';
      new.error := null;
      new.attempts := 0;
      new.processing_started_at := null;
      new.processed_at := null;
      new.current_run_id := null;
    else
      new.id := old.id;
      new.status := old.status;
      new.error := old.error;
      new.attempts := old.attempts;
      new.processing_started_at := old.processing_started_at;
      new.processed_at := old.processed_at;
      new.current_run_id := old.current_run_id;
    end if;
  end if;
  return new;
end;
$$;

create trigger scan_photos_before_write before insert or update on public.scan_photos
  for each row execute function private.scan_photo_before_write();

-- ---------------------------------------------------------------------------------------------
-- scan_items
-- ---------------------------------------------------------------------------------------------

alter table public.scan_items
  add column session_id uuid references public.scan_sessions (id) on delete cascade,
  -- `vision`: detected on a photo; `manual`: a forgotten book added by hand during the review.
  add column source text not null default 'vision' check (source in ('vision', 'manual')),
  add column notes text check (notes is null or char_length(notes) <= 500),
  -- A spine seen but not readable (`raw_title` null): counted, never matched.
  add column unreadable boolean not null default false,
  -- The work proposed when `match_status = 'matched'` (= candidates[0].work_id).
  add column proposed_work_id text check (proposed_work_id ~ '^OL[0-9]+W$'),
  -- Same book already detected on another photo of the session (the earlier item).
  add column duplicate_of_item_id uuid references public.scan_items (id) on delete set null,
  -- A copy of the proposed work already in the household ("déjà dans ta bibliothèque").
  add column existing_copy_id uuid references public.copies (id) on delete set null,
  add column run_id uuid references public.scan_photo_runs (id) on delete set null,
  add column resolved_at timestamptz;

update public.scan_items i set session_id = p.session_id
from public.scan_photos p where p.id = i.photo_id and i.session_id is null;
update public.scan_items set candidates = '[]'::jsonb where candidates is null;

alter table public.scan_items
  alter column session_id set not null,
  alter column photo_id drop not null,
  alter column candidates set default '[]'::jsonb,
  alter column candidates set not null,
  add constraint scan_items_vision_has_photo check (source = 'manual' or photo_id is not null),
  add constraint scan_items_candidates_array check (jsonb_typeof(candidates) = 'array');

create index scan_items_session_id_idx on public.scan_items (session_id);
create index scan_items_proposed_work_id_idx on public.scan_items (session_id, proposed_work_id);

-- Keeps session_id consistent with the photo, and limits client writes: a client inserts manual
-- items only (title, author, notes, bbox, crop) and may later correct that text; match results,
-- duplicates and resolutions are written by the functions.
create function private.scan_item_before_write() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_session_id uuid;
  v_household_id uuid;
begin
  if current_user = 'authenticated' and tg_op = 'UPDATE' then
    new.id := old.id;
    new.session_id := old.session_id;
    new.photo_id := old.photo_id;
    new.source := old.source;
    new.confidence := old.confidence;
    new.unreadable := old.unreadable;
    new.match_status := old.match_status;
    new.proposed_work_id := old.proposed_work_id;
    new.candidates := old.candidates;
    new.duplicate_of_item_id := old.duplicate_of_item_id;
    new.existing_copy_id := old.existing_copy_id;
    new.resolution := old.resolution;
    new.copy_id := old.copy_id;
    new.run_id := old.run_id;
    new.resolved_at := old.resolved_at;
  elsif current_user = 'authenticated' then
    new.source := 'manual';
    new.confidence := null;
    new.unreadable := false;
    new.match_status := null;
    new.proposed_work_id := null;
    new.candidates := '[]'::jsonb;
    new.duplicate_of_item_id := null;
    new.existing_copy_id := null;
    new.resolution := null;
    new.copy_id := null;
    new.run_id := null;
    new.resolved_at := null;
  end if;

  if new.photo_id is not null then
    select p.session_id into v_session_id from public.scan_photos p where p.id = new.photo_id;
    if new.session_id is null then
      new.session_id := v_session_id;
    elsif new.session_id is distinct from v_session_id then
      raise exception 'invalid_scan_session_change' using errcode = '22023';
    end if;
  end if;

  if new.spine_crop_path is not null then
    select s.household_id into v_household_id from public.scan_sessions s where s.id = new.session_id;
    if private.storage_object_household(new.spine_crop_path) is distinct from v_household_id then
      raise exception 'invalid_storage_path' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

create trigger scan_items_before_write before insert or update on public.scan_items
  for each row execute function private.scan_item_before_write();

-- RLS: by session (manual items have no photo). Runs are readable by the household.
drop policy scan_items_all on public.scan_items;
create policy scan_items_all on public.scan_items
  for all to authenticated
  using (private.can_access_scan_session(session_id))
  with check (private.can_access_scan_session(session_id));

alter table public.scan_photo_runs enable row level security;
revoke all on public.scan_photo_runs from anon;
revoke insert, update, delete on public.scan_photo_runs from authenticated;
create policy scan_photo_runs_select on public.scan_photo_runs
  for select to authenticated
  using (private.can_access_scan_session(session_id));

-- Column privileges for the client writes (a later hardening may have narrowed the table-level
-- ones): the app chooses the ids of sessions and photos, they are part of the Storage paths.
grant insert (id, household_id, location, status) on public.scan_sessions to authenticated;
grant update (location, status) on public.scan_sessions to authenticated;
grant insert (id, session_id, width, height, tiles) on public.scan_photos to authenticated;
grant update (width, height, tiles) on public.scan_photos to authenticated;
grant insert (session_id, photo_id, raw_title, raw_author, notes, bbox, spine_crop_path)
  on public.scan_items to authenticated;
grant update (raw_title, raw_author, notes, bbox, spine_crop_path) on public.scan_items to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Processing RPCs (service role only, called by the scan-shelf Edge Function)
-- ---------------------------------------------------------------------------------------------

-- Claims a photo for processing. Outcomes:
--   claimed             a new run started: { run_id, photo: { id, session_id, household_id,
--                       storage_path, tiles, width, height } }
--   already_processing  a run started less than p_stale_seconds ago is still going
--   already_done        done (and not p_force)
--   session_closed      the session is completed or cancelled
--   not_found
-- A photo in `error`, `uploaded`, stuck in `processing` for longer than p_stale_seconds, or
-- `done` with p_force, is (re)claimed: the previous run, if any, is marked superseded.
create function public.scan_photo_claim(
  p_photo_id uuid,
  p_force boolean default false,
  p_stale_seconds integer default 300
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_photo public.scan_photos;
  v_session public.scan_sessions;
  v_run_id uuid;
begin
  select * into v_photo from public.scan_photos p where p.id = p_photo_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  select * into v_session from public.scan_sessions s where s.id = v_photo.session_id;

  if v_session.status in ('completed', 'cancelled') then
    return jsonb_build_object('outcome', 'session_closed', 'status', v_photo.status);
  end if;
  if v_photo.status = 'processing'
    and v_photo.processing_started_at > now() - make_interval(secs => greatest(p_stale_seconds, 1))
  then
    return jsonb_build_object(
      'outcome', 'already_processing', 'status', v_photo.status, 'run_id', v_photo.current_run_id
    );
  end if;
  if v_photo.status = 'done' and not coalesce(p_force, false) then
    return jsonb_build_object('outcome', 'already_done', 'status', v_photo.status);
  end if;

  update public.scan_photo_runs r
  set status = 'superseded', finished_at = now()
  where r.photo_id = v_photo.id and r.status = 'running';

  insert into public.scan_photo_runs (photo_id, session_id, tiles_count)
  values (v_photo.id, v_photo.session_id, jsonb_array_length(v_photo.tiles))
  returning id into v_run_id;

  update public.scan_photos p
  set status = 'processing',
      processing_started_at = now(),
      attempts = p.attempts + 1,
      error = null,
      current_run_id = v_run_id
  where p.id = v_photo.id;

  update public.scan_sessions s set status = 'processing'
  where s.id = v_session.id and s.status in ('capturing', 'review');

  return jsonb_build_object(
    'outcome', 'claimed',
    'status', 'processing',
    'run_id', v_run_id,
    'photo', jsonb_build_object(
      'id', v_photo.id,
      'session_id', v_photo.session_id,
      'household_id', v_session.household_id,
      'storage_path', v_photo.storage_path,
      'tiles', v_photo.tiles,
      'width', v_photo.width,
      'height', v_photo.height
    )
  );
end;
$$;

-- Records the run metrics given by the function (`p_run`: provider, model, models_tried,
-- fallback_used, vision_calls, input_tokens, output_tokens, vision_latency_ms, latency_ms,
-- items_count).
create function private.finish_scan_run(
  p_run_id uuid,
  p_status text,
  p_run jsonb,
  p_error text
) returns void
language sql
security definer
set search_path = ''
as $$
  update public.scan_photo_runs r
  set status = p_status,
      finished_at = now(),
      error = left(p_error, 1000),
      provider = coalesce(p_run ->> 'provider', r.provider),
      model = coalesce(p_run ->> 'model', r.model),
      models_tried = coalesce(
        (select array_agg(value) from jsonb_array_elements_text(
          case when jsonb_typeof(p_run -> 'models_tried') = 'array' then p_run -> 'models_tried' else '[]'::jsonb end
        )),
        r.models_tried
      ),
      fallback_used = coalesce((p_run ->> 'fallback_used')::boolean, r.fallback_used),
      vision_calls = coalesce((p_run ->> 'vision_calls')::integer, r.vision_calls),
      input_tokens = coalesce((p_run ->> 'input_tokens')::integer, r.input_tokens),
      output_tokens = coalesce((p_run ->> 'output_tokens')::integer, r.output_tokens),
      vision_latency_ms = coalesce((p_run ->> 'vision_latency_ms')::integer, r.vision_latency_ms),
      latency_ms = coalesce((p_run ->> 'latency_ms')::integer, r.latency_ms),
      items_count = coalesce((p_run ->> 'items_count')::integer, r.items_count)
  where r.id = p_run_id;
$$;

-- Moves the session to `review` once none of its photos waits or runs.
create function private.refresh_scan_session_status(p_session_id uuid) returns void
language sql
security definer
set search_path = ''
as $$
  update public.scan_sessions s set status = 'review'
  where s.id = p_session_id
    and s.status = 'processing'
    and not exists (
      select 1 from public.scan_photos p
      where p.session_id = p_session_id and p.status in ('uploaded', 'processing')
    );
$$;

-- Writes the result of a run, if it is still the photo's current run (a superseded run is
-- discarded). In one transaction, under a lock on the session (so two photos completing at once
-- see each other's items):
-- - replaces the photo's unresolved vision items with `p_items` (array of { raw_title,
--   raw_author, confidence, bbox, notes, unreadable, match_status, proposed_work_id,
--   candidates });
-- - flags duplicates of items of the session's other photos (same proposed work, or same raw
--   title and author when unmatched): `duplicate_of_item_id` = the earlier item;
-- - flags copies already in the household (`existing_copy_id`, same Open Library work);
-- - marks the photo `done` and the run `done`.
-- Returns { applied, items }.
create function public.scan_photo_complete(
  p_photo_id uuid,
  p_run_id uuid,
  p_items jsonb,
  p_run jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session public.scan_sessions;
  v_photo public.scan_photos;
  v_count integer;
begin
  select s.* into v_session
  from public.scan_sessions s join public.scan_photos p on p.session_id = s.id
  where p.id = p_photo_id
  for update of s;
  if not found then
    return jsonb_build_object('applied', false, 'items', 0);
  end if;
  select * into v_photo from public.scan_photos p where p.id = p_photo_id for update;

  if v_photo.current_run_id is distinct from p_run_id or v_photo.status <> 'processing' then
    perform private.finish_scan_run(p_run_id, 'superseded', p_run, null);
    return jsonb_build_object('applied', false, 'items', 0);
  end if;

  delete from public.scan_items i
  where i.photo_id = p_photo_id and i.source = 'vision' and i.resolution is null;

  insert into public.scan_items (
    session_id, photo_id, source, raw_title, raw_author, confidence, bbox, notes, unreadable,
    match_status, proposed_work_id, candidates, run_id
  )
  select
    v_session.id, p_photo_id, 'vision',
    nullif(btrim(x.raw_title), ''), nullif(btrim(x.raw_author), ''),
    least(greatest(x.confidence, 0), 1), x.bbox, x.notes, coalesce(x.unreadable, false),
    x.match_status, x.proposed_work_id, coalesce(x.candidates, '[]'::jsonb), p_run_id
  from jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) as x(
    raw_title text, raw_author text, confidence real, bbox jsonb, notes text, unreadable boolean,
    match_status text, proposed_work_id text, candidates jsonb
  );
  get diagnostics v_count = row_count;

  update public.scan_items i
  set duplicate_of_item_id = (
    select o.id
    from public.scan_items o
    where o.session_id = i.session_id
      and o.id <> i.id
      and o.photo_id is distinct from i.photo_id
      and o.duplicate_of_item_id is null
      and not o.unreadable
      and (
        (i.proposed_work_id is not null and o.proposed_work_id = i.proposed_work_id)
        or (
          i.proposed_work_id is null and o.proposed_work_id is null
          and private.scan_text_key(i.raw_title) is not null
          and private.scan_text_key(o.raw_title) = private.scan_text_key(i.raw_title)
          and coalesce(private.scan_text_key(o.raw_author), '') = coalesce(private.scan_text_key(i.raw_author), '')
        )
      )
    order by o.created_at, o.id
    limit 1
  )
  where i.photo_id = p_photo_id and i.run_id = p_run_id and not i.unreadable;

  update public.scan_items i
  set existing_copy_id = (
    select c.id from public.copies c
    where c.household_id = v_session.household_id and c.ol_work_id = i.proposed_work_id
    order by c.created_at, c.id
    limit 1
  )
  where i.photo_id = p_photo_id and i.run_id = p_run_id and i.proposed_work_id is not null;

  update public.scan_photos p
  set status = 'done', processed_at = now(), error = null
  where p.id = p_photo_id;

  perform private.finish_scan_run(p_run_id, 'done', p_run || jsonb_build_object('items_count', v_count), null);
  perform private.refresh_scan_session_status(v_session.id);
  return jsonb_build_object('applied', true, 'items', v_count);
end;
$$;

-- Marks the photo `error` (if `p_run_id` is still its current run) with a message safe to show.
create function public.scan_photo_fail(
  p_photo_id uuid,
  p_run_id uuid,
  p_error text,
  p_run jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_photo public.scan_photos;
begin
  select * into v_photo from public.scan_photos p where p.id = p_photo_id for update;
  if not found or v_photo.current_run_id is distinct from p_run_id or v_photo.status <> 'processing' then
    perform private.finish_scan_run(p_run_id, 'superseded', p_run, p_error);
    return jsonb_build_object('applied', false);
  end if;
  update public.scan_photos p
  set status = 'error', error = left(coalesce(p_error, 'unknown error'), 500)
  where p.id = p_photo_id;
  perform private.finish_scan_run(p_run_id, 'error', p_run, p_error);
  perform private.refresh_scan_session_status(v_photo.session_id);
  return jsonb_build_object('applied', true);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Commit of a session (called by the app)
-- ---------------------------------------------------------------------------------------------

-- Applies the user's decisions (ScanDecisionSchema in packages/shared, an array of
-- { item_id, action, … }), creates the copies (`added_via = 'scan_shelf'`, catalogue snapshot,
-- location), resolves every other unresolved item of the session as `skipped`, and marks the
-- session completed. Items already resolved are left alone: calling it again is harmless and
-- returns the same summary. Runs as definer with an explicit membership check; copies are
-- created through `add_copy`, so the provenance and library-sync triggers fire as usual.
-- Returns { sessionId, added, custom, skipped, alreadyOwned, unreadable } over the whole session;
-- skipped and alreadyOwned leave out duplicates (a book seen on two photos counts once).
create function public.commit_scan_session(
  p_session_id uuid,
  p_location text default null,
  p_decisions jsonb default '[]'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session public.scan_sessions;
  v_location text;
  v_decision jsonb;
  v_action text;
  v_item public.scan_items;
  v_candidate jsonb;
  v_work_id text;
  v_title text;
  v_authors text[];
  v_cover_id bigint;
  v_cover_path text;
  v_item_location text;
  v_copy public.copies;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select * into v_session from public.scan_sessions s where s.id = p_session_id for update;
  if not found or not private.is_household_member(v_session.household_id) then
    raise exception 'scan_session_not_found' using errcode = 'PT404';
  end if;
  if v_session.status = 'cancelled' then
    raise exception 'session_cancelled' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.scan_photos p
    where p.session_id = p_session_id and p.status in ('uploaded', 'processing')
  ) then
    raise exception 'photos_pending' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_decisions, '[]'::jsonb)) <> 'array' then
    raise exception 'invalid_decisions' using errcode = '22023';
  end if;

  v_location := left(coalesce(nullif(btrim(coalesce(p_location, '')), ''), v_session.location), 200);

  for v_decision in select value from jsonb_array_elements(coalesce(p_decisions, '[]'::jsonb)) loop
    if jsonb_typeof(v_decision) <> 'object'
      or coalesce(v_decision ->> 'item_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then
      raise exception 'invalid_decision' using errcode = '22023';
    end if;
    v_action := v_decision ->> 'action';
    if v_action is null or v_action not in ('accepted', 'chose_candidate', 'saved_custom', 'skipped') then
      raise exception 'invalid_decision' using errcode = '22023',
        detail = format('item %s: unknown action', v_decision ->> 'item_id');
    end if;

    select * into v_item from public.scan_items i
    where i.id = (v_decision ->> 'item_id')::uuid and i.session_id = p_session_id
    for update;
    if not found then
      raise exception 'scan_item_not_found' using errcode = 'PT404',
        detail = format('item %s', v_decision ->> 'item_id');
    end if;
    if v_item.resolution is not null then
      continue;
    end if;

    v_item_location := case
      when v_decision ? 'location' then left(nullif(btrim(coalesce(v_decision ->> 'location', '')), ''), 200)
      else v_location
    end;
    v_copy := null;

    if v_action in ('accepted', 'chose_candidate') then
      v_work_id := case when v_action = 'accepted' then v_item.proposed_work_id else v_decision ->> 'work_id' end;
      if v_work_id is null or v_work_id !~ '^OL[0-9]+W$' then
        raise exception 'invalid_decision' using errcode = '22023',
          detail = format('item %s: no work to add', v_item.id);
      end if;
      select c into v_candidate
      from jsonb_array_elements(v_item.candidates) c
      where c ->> 'work_id' = v_work_id
      limit 1;
      v_title := coalesce(nullif(btrim(v_decision ->> 'title'), ''), v_candidate ->> 'title');
      if v_title is null then
        raise exception 'title_required' using errcode = '22023',
          detail = format('item %s: work %s is not a candidate, give its title', v_item.id, v_work_id);
      end if;
      v_authors := coalesce(
        (select array_agg(a) from jsonb_array_elements_text(
          case when jsonb_typeof(v_decision -> 'authors') = 'array' then v_decision -> 'authors' end
        ) a),
        (select array_agg(a) from jsonb_array_elements_text(
          case when jsonb_typeof(v_candidate -> 'authors') = 'array' then v_candidate -> 'authors' end
        ) a),
        '{}'
      );
      v_cover_id := case
        when jsonb_typeof(v_decision -> 'cover_id') = 'number' then (v_decision ->> 'cover_id')::bigint
        when v_decision ? 'cover_id' then null
        when jsonb_typeof(v_candidate -> 'cover_id') = 'number' then (v_candidate ->> 'cover_id')::bigint
      end;
      v_copy := public.add_copy(
        p_title => v_title,
        p_authors => v_authors,
        p_ol_work_id => v_work_id,
        p_cover_url => case when v_cover_id > 0
          then 'https://covers.openlibrary.org/b/id/' || v_cover_id || '-M.jpg' end,
        p_location => v_item_location,
        p_added_via => 'scan_shelf',
        p_household_id => v_session.household_id
      );
    elsif v_action = 'saved_custom' then
      v_title := coalesce(nullif(btrim(v_decision ->> 'title'), ''), v_item.raw_title);
      if v_title is null then
        raise exception 'title_required' using errcode = '22023',
          detail = format('item %s: nothing was read, give a title', v_item.id);
      end if;
      v_authors := coalesce(
        (select array_agg(btrim(a)) from jsonb_array_elements_text(
          case when jsonb_typeof(v_decision -> 'authors') = 'array' then v_decision -> 'authors' end
        ) a where btrim(a) <> ''),
        case when jsonb_typeof(v_decision -> 'authors') = 'array' then '{}'::text[] end,
        case when v_item.raw_author is not null then array[v_item.raw_author] else '{}'::text[] end
      );
      v_cover_path := nullif(btrim(coalesce(v_decision ->> 'cover_path', '')), '');
      if v_cover_path is not null
        and private.storage_object_household(v_cover_path) is distinct from v_session.household_id
      then
        raise exception 'invalid_storage_path' using errcode = '22023';
      end if;
      v_copy := public.add_copy(
        p_title => v_title,
        p_authors => v_authors,
        p_cover_url => v_cover_path,
        p_custom_source => 'scan',
        p_location => v_item_location,
        p_added_via => 'scan_shelf',
        p_household_id => v_session.household_id
      );
      update public.custom_books b set spine_crop_path = v_item.spine_crop_path
      where b.id = v_copy.custom_book_id and v_item.spine_crop_path is not null;
    end if;

    update public.scan_items i
    set resolution = v_action, copy_id = v_copy.id, resolved_at = now()
    where i.id = v_item.id;
  end loop;

  update public.scan_items i
  set resolution = 'skipped', resolved_at = now()
  where i.session_id = p_session_id and i.resolution is null;

  update public.scan_sessions s
  set status = 'completed',
      completed_at = coalesce(s.completed_at, now()),
      location = coalesce(v_location, s.location)
  where s.id = p_session_id;

  return (
    select jsonb_build_object(
      'sessionId', p_session_id,
      'added', count(*) filter (where i.resolution in ('accepted', 'chose_candidate')),
      'custom', count(*) filter (where i.resolution = 'saved_custom'),
      'skipped', count(*) filter (
        where i.resolution = 'skipped' and not i.unreadable and i.duplicate_of_item_id is null
          and i.existing_copy_id is null
      ),
      'alreadyOwned', count(*) filter (
        where i.resolution = 'skipped' and not i.unreadable and i.duplicate_of_item_id is null
          and i.existing_copy_id is not null
      ),
      'unreadable', count(*) filter (where i.unreadable)
    )
    from public.scan_items i
    where i.session_id = p_session_id
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------

revoke all on function
  public.scan_photo_claim(uuid, boolean, integer),
  public.scan_photo_complete(uuid, uuid, jsonb, jsonb),
  public.scan_photo_fail(uuid, uuid, text, jsonb),
  public.commit_scan_session(uuid, text, jsonb)
from public, anon, authenticated;

grant execute on function
  public.scan_photo_claim(uuid, boolean, integer),
  public.scan_photo_complete(uuid, uuid, jsonb, jsonb),
  public.scan_photo_fail(uuid, uuid, text, jsonb)
to service_role;

grant execute on function public.commit_scan_session(uuid, text, jsonb) to authenticated, service_role;

revoke all on function
  private.is_valid_tile_list(jsonb),
  private.storage_object_household(text),
  private.can_access_storage_object(text),
  private.scan_text_key(text),
  private.finish_scan_run(uuid, text, jsonb, text),
  private.refresh_scan_session_status(uuid)
from public;
grant execute on function
  private.is_valid_tile_list(jsonb),
  private.storage_object_household(text),
  private.can_access_storage_object(text),
  private.scan_text_key(text)
to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Storage: private buckets, one folder per household
-- ---------------------------------------------------------------------------------------------

-- scans: `{household_id}/{session_id}/{photo_id}.jpg`, `…/{photo_id}/tile-{i}.jpg`,
--        `{household_id}/search/{uuid}.jpg`, spine crops.
-- covers: visuals of custom books, `{household_id}/…`.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('scans', 'scans', false, 15728640, array['image/jpeg', 'image/png']),
  ('covers', 'covers', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy household_files_select on storage.objects
  for select to authenticated
  using (bucket_id in ('scans', 'covers') and private.can_access_storage_object(name));

create policy household_files_insert on storage.objects
  for insert to authenticated
  with check (bucket_id in ('scans', 'covers') and private.can_access_storage_object(name));

create policy household_files_update on storage.objects
  for update to authenticated
  using (bucket_id in ('scans', 'covers') and private.can_access_storage_object(name))
  with check (bucket_id in ('scans', 'covers') and private.can_access_storage_object(name));

create policy household_files_delete on storage.objects
  for delete to authenticated
  using (bucket_id in ('scans', 'covers') and private.can_access_storage_object(name));

-- ---------------------------------------------------------------------------------------------
-- Realtime: progress of a session (RLS applies to the subscribers)
-- ---------------------------------------------------------------------------------------------

do $$
declare
  v_table text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_table in array array['scan_sessions', 'scan_photos', 'scan_items'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
    end loop;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Phase 1 follow-ups requested by the app
-- ---------------------------------------------------------------------------------------------

-- (a) `p_status` null clears the status: give it a default so the generated types show it as
-- optional / nullable.
create or replace function public.set_read_status(
  p_member_id uuid,
  p_work_key text,
  p_status text default null,
  p_finished_at date default null
) returns public.reads
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_read public.reads;
begin
  if not private.is_valid_work_key(coalesce(p_work_key, '')) then
    raise exception 'invalid_work_key' using errcode = '22023';
  end if;
  if p_status is not null and p_status not in ('to_read', 'reading', 'read') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if not private.can_write_member(p_member_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  if p_status is null then
    delete from public.reads r where r.member_id = p_member_id and r.work_key = p_work_key;
    return null;
  end if;

  insert into public.reads as r (member_id, work_key, status, finished_at)
  values (
    p_member_id,
    p_work_key,
    p_status,
    case when p_status = 'read' then coalesce(p_finished_at, current_date) end
  )
  on conflict (member_id, work_key) do update
  set status = excluded.status,
      finished_at = case
        when excluded.status = 'read' then coalesce(p_finished_at, r.finished_at, current_date)
      end
  returning * into v_read;

  return v_read;
end;
$$;

-- (b) Onboarding done: set by the app through update_my_profile(p_onboarded => true).
alter table public.profiles add column onboarded_at timestamptz;

drop function public.update_my_profile(text, text, text);

-- Updates the caller's profile. A new display name is also applied to the caller's member rows.
-- `p_onboarded`: true sets `onboarded_at` (kept if already set), false clears it.
create function public.update_my_profile(
  p_display_name text default null,
  p_avatar_url text default null,
  p_library_visibility text default null,
  p_onboarded boolean default null
) returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
  v_name text;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_display_name is not null then
    v_name := private.clean_name(p_display_name, 'display_name');
  end if;
  if p_library_visibility is not null
    and p_library_visibility not in ('private', 'friends', 'public')
  then
    raise exception 'invalid_library_visibility' using errcode = '22023';
  end if;

  update public.profiles p
  set display_name = coalesce(v_name, p.display_name),
      avatar_url = coalesce(p_avatar_url, p.avatar_url),
      library_visibility = coalesce(p_library_visibility, p.library_visibility),
      onboarded_at = case
        when p_onboarded is null then p.onboarded_at
        when p_onboarded then coalesce(p.onboarded_at, now())
      end
  where p.id = (select auth.uid())
  returning * into v_profile;

  if v_name is not null then
    update public.household_members m set display_name = v_name
    where m.user_id = (select auth.uid());
  end if;

  return v_profile;
end;
$$;

revoke all on function public.update_my_profile(text, text, text, boolean) from public, anon;
grant execute on function public.update_my_profile(text, text, text, boolean)
  to authenticated, service_role;
