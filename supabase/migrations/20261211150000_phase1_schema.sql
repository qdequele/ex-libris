-- Phase 1 schema: households, profiles, copies, reading statuses, and the tables later phases
-- need (loans, invites, friendships, scan_*), created now so their migrations only add policies
-- and logic.
--
-- Work / edition / copy: reads and reviews attach to a work (`work_key`), loans, gifts,
-- provenance and location attach to a copy.

-- Non-exposed schema (not in `api.schemas`): RLS helpers, triggers, the sync outbox.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- Keeps `updated_at` current on every update.
create function private.touch_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- A work key is `ol:<Open Library work id>` or `custom:<custom_books.id>`.
create function private.is_valid_work_key(p_work_key text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_work_key ~ '^(ol:OL[0-9]+W|custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$';
$$;

-- ---------------------------------------------------------------------------------------------
-- Households and profiles
-- ---------------------------------------------------------------------------------------------

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 100),
  avatar_url text,
  library_visibility text not null default 'friends'
    check (library_visibility in ('private', 'friends', 'public')),
  active_household_id uuid references public.households (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_touch_updated_at before update on public.profiles
  for each row execute function private.touch_updated_at();

-- A member is either a user (`user_id` set) or a managed profile without an account (a child).
-- Reads and reviews reference the member, not the user.
create table public.household_members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid references auth.users (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 100),
  role text not null default 'member' check (role in ('owner', 'member')),
  is_managed boolean not null default false,
  created_at timestamptz not null default now(),
  constraint household_members_managed_without_user check (is_managed = (user_id is null)),
  constraint household_members_managed_not_owner check (not is_managed or role = 'member'),
  constraint household_members_one_row_per_user unique (household_id, user_id)
);

create index household_members_user_id_idx on public.household_members (user_id);

-- ---------------------------------------------------------------------------------------------
-- Books and copies
-- ---------------------------------------------------------------------------------------------

-- Books not found in the catalogue.
create table public.custom_books (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 500),
  authors text[] not null default '{}',
  -- Normalised ISBN-13, digits only (`normalizeIsbn` in packages/shared).
  isbn text check (isbn ~ '^97[89][0-9]{10}$'),
  cover_path text,
  spine_crop_path text,
  source text not null default 'manual' check (source in ('scan', 'manual', 'photo_search')),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index custom_books_household_id_idx on public.custom_books (household_id);

-- A physical book. Either a catalogue work (`ol_work_id`) or a custom book, never both.
create table public.copies (
  id uuid primary key default gen_random_uuid(),
  -- Current owner.
  household_id uuid not null references public.households (id) on delete cascade,
  ol_work_id text check (ol_work_id ~ '^OL[0-9]+W$'),
  ol_edition_id text check (ol_edition_id ~ '^OL[0-9]+M$'),
  isbn text check (isbn ~ '^97[89][0-9]{10}$'),
  custom_book_id uuid references public.custom_books (id) on delete restrict,
  -- Key of the work this copy is an instance of, as used by `reads` and `reviews`.
  -- Never null: copies_catalogue_xor_custom guarantees one of the ids.
  work_key text generated always as (
    case
      when ol_work_id is not null then 'ol:' || ol_work_id
      else 'custom:' || custom_book_id::text
    end
  ) stored,
  -- Snapshot of the catalogue entry, for display without the catalogue (offline).
  title_snapshot text not null check (char_length(btrim(title_snapshot)) between 1 and 500),
  authors_snapshot text[] not null default '{}',
  cover_url_snapshot text,
  -- Free text, e.g. "Salon, étagère 2".
  location text check (location is null or char_length(location) <= 200),
  status text not null default 'home' check (status in ('home', 'lent_out', 'given_away')),
  added_via text not null default 'manual'
    check (added_via in ('scan_shelf', 'isbn', 'search', 'manual', 'gift', 'loan_in')),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint copies_catalogue_xor_custom check (num_nonnulls(ol_work_id, custom_book_id) = 1)
);

create index copies_household_id_idx on public.copies (household_id);
create index copies_work_key_idx on public.copies (household_id, work_key);
create index copies_custom_book_id_idx on public.copies (custom_book_id);

create trigger copies_touch_updated_at before update on public.copies
  for each row execute function private.touch_updated_at();

-- A copy may only point to a custom book of its own household (the foreign key alone would
-- accept any id, bypassing RLS). Checked when the link is set, not when the copy later moves to
-- another household (a gift, Phase 3).
create function private.check_copy_custom_book() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.custom_book_id is not null
    and (tg_op = 'INSERT' or new.custom_book_id is distinct from old.custom_book_id)
    and not exists (
      select 1 from public.custom_books b
      where b.id = new.custom_book_id and b.household_id = new.household_id
    )
  then
    raise exception 'custom_book_not_in_household' using errcode = '23503';
  end if;
  return new;
end;
$$;

create trigger copies_check_custom_book before insert or update of custom_book_id on public.copies
  for each row execute function private.check_copy_custom_book();

-- Provenance of a copy. Written by triggers only.
create table public.copy_events (
  id uuid primary key default gen_random_uuid(),
  copy_id uuid not null references public.copies (id) on delete cascade,
  type text not null check (type in ('added', 'lent', 'returned', 'given', 'received')),
  from_household_id uuid references public.households (id) on delete set null,
  to_household_id uuid references public.households (id) on delete set null,
  at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users (id) on delete set null
);

create index copy_events_copy_id_idx on public.copy_events (copy_id, at);

-- ---------------------------------------------------------------------------------------------
-- Reading statuses and reviews: per member (profile), per work
-- ---------------------------------------------------------------------------------------------

create table public.reads (
  member_id uuid not null references public.household_members (id) on delete cascade,
  work_key text not null check (private.is_valid_work_key(work_key)),
  status text not null check (status in ('to_read', 'reading', 'read')),
  finished_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (member_id, work_key)
);

create index reads_work_key_idx on public.reads (work_key);

create trigger reads_touch_updated_at before update on public.reads
  for each row execute function private.touch_updated_at();

create table public.reviews (
  member_id uuid not null references public.household_members (id) on delete cascade,
  work_key text not null check (private.is_valid_work_key(work_key)),
  rating smallint check (rating between 1 and 5),
  comment text check (comment is null or char_length(comment) <= 5000),
  visibility text not null default 'friends' check (visibility in ('private', 'friends', 'public')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (member_id, work_key),
  constraint reviews_rating_or_comment check (rating is not null or comment is not null)
);

create index reviews_work_key_idx on public.reviews (work_key);

create trigger reviews_touch_updated_at before update on public.reviews
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------------------------
-- Later phases (created now, policies and logic come with their phase)
-- ---------------------------------------------------------------------------------------------

-- Phase 3: loans and gifts of a copy.
create table public.loans (
  id uuid primary key default gen_random_uuid(),
  copy_id uuid not null references public.copies (id) on delete cascade,
  type text not null check (type in ('loan', 'gift')),
  from_household_id uuid not null references public.households (id) on delete cascade,
  -- Null until the invitation is accepted.
  to_user_id uuid references auth.users (id) on delete set null,
  to_household_id uuid references public.households (id) on delete set null,
  invite_id uuid,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'returned', 'completed', 'cancelled')),
  due_date date,
  started_at timestamptz,
  ended_at timestamptz,
  note text,
  created_at timestamptz not null default now()
);

create index loans_copy_id_idx on public.loans (copy_id);

-- Phase 3: invitation links (loan, gift, friend, household).
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  token text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  created_by uuid not null references auth.users (id) on delete cascade,
  loan_id uuid references public.loans (id) on delete cascade,
  type text not null check (type in ('loan', 'gift', 'friend', 'household')),
  expires_at timestamptz not null default now() + interval '14 days',
  accepted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.loans
  add constraint loans_invite_id_fkey foreign key (invite_id)
  references public.invites (id) on delete set null;

-- Phase 4: friendships. `user_a` asked, `user_b` accepts.
create table public.friendships (
  user_a uuid not null references auth.users (id) on delete cascade,
  user_b uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  constraint friendships_not_self check (user_a <> user_b)
);

-- One friendship per pair, whatever the direction.
create unique index friendships_pair_idx
  on public.friendships (least(user_a, user_b), greatest(user_a, user_b));

-- Phase 2: shelf scans.
create table public.scan_sessions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  status text not null default 'capturing'
    check (status in ('capturing', 'processing', 'review', 'completed', 'cancelled')),
  created_at timestamptz not null default now()
);

create index scan_sessions_household_id_idx on public.scan_sessions (household_id);

create table public.scan_photos (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.scan_sessions (id) on delete cascade,
  storage_path text not null,
  status text not null default 'uploaded'
    check (status in ('uploaded', 'processing', 'done', 'error')),
  created_at timestamptz not null default now()
);

create index scan_photos_session_id_idx on public.scan_photos (session_id);

create table public.scan_items (
  id uuid primary key default gen_random_uuid(),
  photo_id uuid not null references public.scan_photos (id) on delete cascade,
  raw_title text,
  raw_author text,
  confidence real check (confidence is null or confidence between 0 and 1),
  bbox jsonb,
  spine_crop_path text,
  match_status text check (match_status in ('matched', 'ambiguous', 'not_found')),
  -- Top 3 catalogue candidates.
  candidates jsonb,
  resolution text check (resolution in ('accepted', 'chose_candidate', 'saved_custom', 'skipped')),
  copy_id uuid references public.copies (id) on delete set null,
  created_at timestamptz not null default now()
);

create index scan_items_photo_id_idx on public.scan_items (photo_id);
