-- Phase 1 logic: sign-up, provenance, and the RPCs the app calls so it never chains several
-- writes from the client.
--
-- Errors raised here (PostgREST turns them into HTTP errors with the message as `message`):
--   42501 (403) not_a_household_member, not_allowed
--   22023 (400) invalid_* , *_required, no_active_household
--   P0002 (404) member_not_found, custom_book_not_found

-- ---------------------------------------------------------------------------------------------
-- Sign-up: profile, default household, owner member, active household
-- ---------------------------------------------------------------------------------------------

create function private.handle_new_user() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_household_id uuid;
begin
  v_name := nullif(btrim(coalesce(
    new.raw_user_meta_data ->> 'display_name',
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'name',
    split_part(coalesce(new.email, ''), '@', 1)
  )), '');
  v_name := left(coalesce(v_name, 'Lecteur'), 100);

  insert into public.households (name, created_by)
  values (left('Bibliothèque de ' || v_name, 100), new.id)
  returning id into v_household_id;

  insert into public.profiles (id, display_name, active_household_id)
  values (new.id, v_name, v_household_id);

  insert into public.household_members (household_id, user_id, display_name, role, is_managed)
  values (v_household_id, new.id, v_name, 'owner', false);

  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------------------------------
-- Provenance: `added` event for every new copy
-- ---------------------------------------------------------------------------------------------

create function private.record_copy_added() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.copy_events (copy_id, type, to_household_id, at)
  values (new.id, 'added', new.household_id, new.created_at);
  return null;
end;
$$;

create trigger copies_record_added after insert on public.copies
  for each row execute function private.record_copy_added();

-- ---------------------------------------------------------------------------------------------
-- Helpers for the RPCs
-- ---------------------------------------------------------------------------------------------

create function private.clean_name(p_value text, p_field text) returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(coalesce(p_value, ''));
begin
  if v = '' then
    raise exception '%_required', p_field using errcode = '22023';
  end if;
  if char_length(v) > 100 then
    raise exception 'invalid_%', p_field using errcode = '22023';
  end if;
  return v;
end;
$$;

-- The given household, or the caller's active household; the caller must be a member.
create function private.resolve_household(p_household_id uuid) returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_household_id uuid := p_household_id;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if v_household_id is null then
    select p.active_household_id into v_household_id
    from public.profiles p where p.id = (select auth.uid());
    if v_household_id is null then
      raise exception 'no_active_household' using errcode = '22023';
    end if;
  end if;
  if not private.is_household_member(v_household_id) then
    raise exception 'not_a_household_member' using errcode = '42501';
  end if;
  return v_household_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Context and profile
-- ---------------------------------------------------------------------------------------------

-- Everything the app needs at start-up, in one call:
-- { profile, households: [{ id, name, created_by, created_at, role, my_member_id, members: [...] }] }
create function public.get_my_context() returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'profile', (select to_jsonb(p) from public.profiles p where p.id = (select auth.uid())),
    'households', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', h.id,
          'name', h.name,
          'created_by', h.created_by,
          'created_at', h.created_at,
          'role', me.role,
          'my_member_id', me.id,
          'members', (
            select jsonb_agg(to_jsonb(m) order by m.is_managed, m.created_at, m.id)
            from public.household_members m
            where m.household_id = h.id
          )
        )
        order by h.created_at, h.id
      )
      from public.households h
      join public.household_members me on me.household_id = h.id and me.user_id = (select auth.uid())
    ), '[]'::jsonb)
  );
$$;

-- Household ids of the caller (used by the Edge Functions with the caller's JWT).
create function public.my_household_ids() returns uuid[]
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_household_ids();
$$;

-- Updates the caller's profile. A new display name is also applied to the caller's member rows.
create function public.update_my_profile(
  p_display_name text default null,
  p_avatar_url text default null,
  p_library_visibility text default null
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
      library_visibility = coalesce(p_library_visibility, p.library_visibility)
  where p.id = (select auth.uid())
  returning * into v_profile;

  if v_name is not null then
    update public.household_members m set display_name = v_name
    where m.user_id = (select auth.uid());
  end if;

  return v_profile;
end;
$$;

create function public.set_active_household(p_household_id uuid) returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
begin
  perform private.resolve_household(p_household_id);
  update public.profiles p set active_household_id = p_household_id
  where p.id = (select auth.uid())
  returning * into v_profile;
  return v_profile;
end;
$$;

-- Creates another household owned by the caller (the default one is created at sign-up).
create function public.create_household(p_name text) returns public.households
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_household public.households;
  v_display_name text;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select p.display_name into v_display_name from public.profiles p where p.id = (select auth.uid());

  insert into public.households (name, created_by)
  values (private.clean_name(p_name, 'name'), (select auth.uid()))
  returning * into v_household;

  insert into public.household_members (household_id, user_id, display_name, role, is_managed)
  values (v_household.id, (select auth.uid()), coalesce(v_display_name, 'Lecteur'), 'owner', false);

  return v_household;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Managed profiles (members without an account, e.g. a child)
-- ---------------------------------------------------------------------------------------------

create function public.create_managed_profile(
  p_display_name text,
  p_household_id uuid default null
) returns public.household_members
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.household_members;
begin
  insert into public.household_members (household_id, user_id, display_name, role, is_managed)
  values (
    private.resolve_household(p_household_id),
    null,
    private.clean_name(p_display_name, 'display_name'),
    'member',
    true
  )
  returning * into v_member;
  return v_member;
end;
$$;

-- Renames my own member row or a managed profile of one of my households.
create function public.rename_household_member(p_member_id uuid, p_display_name text)
returns public.household_members
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.household_members;
  v_name text := private.clean_name(p_display_name, 'display_name');
begin
  if not exists (select 1 from public.household_members m where m.id = p_member_id) then
    raise exception 'member_not_found' using errcode = 'P0002';
  end if;
  if not private.can_write_member(p_member_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  update public.household_members m set display_name = v_name
  where m.id = p_member_id
  returning * into v_member;
  return v_member;
end;
$$;

-- Deletes a managed profile and, with it, its reads and reviews.
create function public.delete_managed_profile(p_member_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.household_members;
begin
  select * into v_member from public.household_members m where m.id = p_member_id;
  if not found then
    raise exception 'member_not_found' using errcode = 'P0002';
  end if;
  if not v_member.is_managed or not private.is_household_member(v_member.household_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  delete from public.household_members m where m.id = p_member_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Copies
-- ---------------------------------------------------------------------------------------------

-- Adds a copy to a household (default: the active one), in one call:
-- - catalogue work: `p_ol_work_id` with the snapshot (`p_title`, `p_authors`, `p_cover_url`);
-- - existing custom book: `p_custom_book_id` (another copy of it);
-- - new custom book: neither id; the custom book is created from `p_title`, `p_authors`,
--   `p_isbn`, `p_cover_url` (stored as `cover_path`) and `p_custom_source`.
-- Runs with the caller's rights: RLS applies to both inserts.
create function public.add_copy(
  p_title text default null,
  p_authors text[] default '{}',
  p_ol_work_id text default null,
  p_ol_edition_id text default null,
  p_isbn text default null,
  p_cover_url text default null,
  p_custom_book_id uuid default null,
  p_custom_source text default 'manual',
  p_location text default null,
  p_added_via text default 'manual',
  p_household_id uuid default null
) returns public.copies
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_household_id uuid := private.resolve_household(p_household_id);
  v_custom public.custom_books;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_authors text[] := coalesce(p_authors, '{}');
  v_cover text := p_cover_url;
  v_copy public.copies;
begin
  if p_ol_work_id is not null and p_custom_book_id is not null then
    raise exception 'invalid_book_reference' using errcode = '22023';
  end if;

  if p_ol_work_id is null then
    if p_custom_book_id is not null then
      select * into v_custom from public.custom_books b
      where b.id = p_custom_book_id and b.household_id = v_household_id;
      if not found then
        raise exception 'custom_book_not_found' using errcode = 'P0002';
      end if;
    else
      if v_title is null then
        raise exception 'title_required' using errcode = '22023';
      end if;
      insert into public.custom_books (household_id, title, authors, isbn, cover_path, source)
      values (v_household_id, v_title, v_authors, p_isbn, p_cover_url, coalesce(p_custom_source, 'manual'))
      returning * into v_custom;
    end if;
    v_title := coalesce(v_title, v_custom.title);
    v_authors := case when cardinality(v_authors) > 0 then v_authors else v_custom.authors end;
    v_cover := coalesce(v_cover, v_custom.cover_path);
  elsif v_title is null then
    raise exception 'title_required' using errcode = '22023';
  end if;

  insert into public.copies (
    household_id, ol_work_id, ol_edition_id, isbn, custom_book_id,
    title_snapshot, authors_snapshot, cover_url_snapshot, location, added_via
  )
  values (
    v_household_id, p_ol_work_id, p_ol_edition_id, coalesce(p_isbn, v_custom.isbn), v_custom.id,
    v_title, v_authors, v_cover, nullif(btrim(coalesce(p_location, '')), ''),
    coalesce(p_added_via, 'manual')
  )
  returning * into v_copy;

  return v_copy;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reading statuses
-- ---------------------------------------------------------------------------------------------

-- Sets the reading status of a member (myself or a managed profile of my household) for a work.
-- `p_status` null clears it (returns null). `finished_at` defaults to today when the status
-- becomes `read`, keeps a previous date otherwise, and is cleared for other statuses.
-- Runs with the caller's rights: the reads policies decide.
create function public.set_read_status(
  p_member_id uuid,
  p_work_key text,
  p_status text,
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

-- ---------------------------------------------------------------------------------------------
-- Privileges: RPCs are for signed-in users only.
-- ---------------------------------------------------------------------------------------------

revoke all on function
  public.get_my_context(),
  public.my_household_ids(),
  public.update_my_profile(text, text, text),
  public.set_active_household(uuid),
  public.create_household(text),
  public.create_managed_profile(text, uuid),
  public.rename_household_member(uuid, text),
  public.delete_managed_profile(uuid),
  public.add_copy(text, text[], text, text, text, text, uuid, text, text, text, uuid),
  public.set_read_status(uuid, text, text, date)
from public, anon;

grant execute on function
  public.get_my_context(),
  public.my_household_ids(),
  public.update_my_profile(text, text, text),
  public.set_active_household(uuid),
  public.create_household(text),
  public.create_managed_profile(text, uuid),
  public.rename_household_member(uuid, text),
  public.delete_managed_profile(uuid),
  public.add_copy(text, text[], text, text, text, text, uuid, text, text, text, uuid),
  public.set_read_status(uuid, text, text, date)
to authenticated, service_role;

revoke all on function
  private.clean_name(text, text),
  private.resolve_household(uuid)
from public;
grant execute on function
  private.clean_name(text, text),
  private.resolve_household(uuid)
to authenticated, service_role;
