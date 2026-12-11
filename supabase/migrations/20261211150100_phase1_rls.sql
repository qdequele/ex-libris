-- Phase 1 row level security.
--
-- A household member reads and writes the copies, custom books and scans of their households.
-- Reads and reviews are readable by members of the member's household, and writable for the
-- caller's own member rows and for the managed profiles of their households (profile switcher).
-- Nobody outside a household sees anything in this phase (friends come in Phase 4).
--
-- Policies call security definer helpers in the non-exposed `private` schema, so a policy on
-- `household_members` never queries `household_members` under RLS again (no recursion).

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

create function private.is_household_member(p_household_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = p_household_id and m.user_id = (select auth.uid())
  );
$$;

create function private.is_household_owner(p_household_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = p_household_id
      and m.user_id = (select auth.uid())
      and m.role = 'owner'
  );
$$;

create function private.my_household_ids() returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(m.household_id order by m.household_id), '{}')
  from public.household_members m
  where m.user_id = (select auth.uid());
$$;

-- The member belongs to one of the caller's households.
create function private.can_read_member(p_member_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.household_members target
    join public.household_members me
      on me.household_id = target.household_id and me.user_id = (select auth.uid())
    where target.id = p_member_id
  );
$$;

-- The member is the caller, or a managed profile of one of the caller's households.
create function private.can_write_member(p_member_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members target
    where target.id = p_member_id
      and (
        target.user_id = (select auth.uid())
        or (
          target.user_id is null
          and exists (
            select 1 from public.household_members me
            where me.household_id = target.household_id and me.user_id = (select auth.uid())
          )
        )
      )
  );
$$;

-- The caller shares a household with this user.
create function private.shares_household_with(p_user_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.household_members other
    join public.household_members me
      on me.household_id = other.household_id and me.user_id = (select auth.uid())
    where other.user_id = p_user_id
  );
$$;

create function private.can_access_scan_session(p_session_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.scan_sessions s
    join public.household_members me
      on me.household_id = s.household_id and me.user_id = (select auth.uid())
    where s.id = p_session_id
  );
$$;

create function private.can_access_scan_photo(p_photo_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.scan_photos p
    join public.scan_sessions s on s.id = p.session_id
    join public.household_members me
      on me.household_id = s.household_id and me.user_id = (select auth.uid())
    where p.id = p_photo_id
  );
$$;

create function private.can_access_copy(p_copy_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.copies c
    join public.household_members me
      on me.household_id = c.household_id and me.user_id = (select auth.uid())
    where c.id = p_copy_id
  );
$$;

revoke all on all functions in schema private from public;
grant execute on function
  private.is_household_member(uuid),
  private.is_household_owner(uuid),
  private.my_household_ids(),
  private.can_read_member(uuid),
  private.can_write_member(uuid),
  private.shares_household_with(uuid),
  private.can_access_scan_session(uuid),
  private.can_access_scan_photo(uuid),
  private.can_access_copy(uuid),
  private.is_valid_work_key(text)
to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- RLS on every table. The anonymous role gets no table privilege at all.
-- ---------------------------------------------------------------------------------------------

alter table public.households enable row level security;
alter table public.profiles enable row level security;
alter table public.household_members enable row level security;
alter table public.custom_books enable row level security;
alter table public.copies enable row level security;
alter table public.copy_events enable row level security;
alter table public.reads enable row level security;
alter table public.reviews enable row level security;
alter table public.loans enable row level security;
alter table public.invites enable row level security;
alter table public.friendships enable row level security;
alter table public.scan_sessions enable row level security;
alter table public.scan_photos enable row level security;
alter table public.scan_items enable row level security;

revoke all on
  public.households,
  public.profiles,
  public.household_members,
  public.custom_books,
  public.copies,
  public.copy_events,
  public.reads,
  public.reviews,
  public.loans,
  public.invites,
  public.friendships,
  public.scan_sessions,
  public.scan_photos,
  public.scan_items
from anon;

-- profiles: my own profile, and the profiles of people I share a household with. Only my own is
-- writable; creation and deletion follow auth.users.
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or private.shares_household_with(id));

create policy profiles_update on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (
    id = (select auth.uid())
    and (active_household_id is null or private.is_household_member(active_household_id))
  );

-- households: readable by members, renamable by owners. Created and joined through RPCs.
create policy households_select on public.households
  for select to authenticated
  using (private.is_household_member(id));

create policy households_update on public.households
  for update to authenticated
  using (private.is_household_owner(id))
  with check (private.is_household_owner(id));

-- household_members: readable by the household. Written through RPCs only.
create policy household_members_select on public.household_members
  for select to authenticated
  using (private.is_household_member(household_id));

-- custom_books, copies: full access for the household.
create policy custom_books_all on public.custom_books
  for all to authenticated
  using (private.is_household_member(household_id))
  with check (private.is_household_member(household_id));

create policy copies_all on public.copies
  for all to authenticated
  using (private.is_household_member(household_id))
  with check (private.is_household_member(household_id));

-- copy_events: readable with the copy; written by triggers only.
create policy copy_events_select on public.copy_events
  for select to authenticated
  using (private.can_access_copy(copy_id));

-- reads, reviews: readable by the member's household, writable for my own member rows and the
-- managed profiles of my households.
create policy reads_select on public.reads
  for select to authenticated
  using (private.can_read_member(member_id));

create policy reads_insert on public.reads
  for insert to authenticated
  with check (private.can_write_member(member_id));

create policy reads_update on public.reads
  for update to authenticated
  using (private.can_write_member(member_id))
  with check (private.can_write_member(member_id));

create policy reads_delete on public.reads
  for delete to authenticated
  using (private.can_write_member(member_id));

create policy reviews_select on public.reviews
  for select to authenticated
  using (private.can_read_member(member_id));

create policy reviews_insert on public.reviews
  for insert to authenticated
  with check (private.can_write_member(member_id));

create policy reviews_update on public.reviews
  for update to authenticated
  using (private.can_write_member(member_id))
  with check (private.can_write_member(member_id));

create policy reviews_delete on public.reviews
  for delete to authenticated
  using (private.can_write_member(member_id));

-- scan_*: full access for the household.
create policy scan_sessions_all on public.scan_sessions
  for all to authenticated
  using (private.is_household_member(household_id))
  with check (private.is_household_member(household_id));

create policy scan_photos_all on public.scan_photos
  for all to authenticated
  using (private.can_access_scan_session(session_id))
  with check (private.can_access_scan_session(session_id));

create policy scan_items_all on public.scan_items
  for all to authenticated
  using (private.can_access_scan_photo(photo_id))
  with check (private.can_access_scan_photo(photo_id));

-- loans, invites, friendships: RLS on and no policy, so no access until their phase.
