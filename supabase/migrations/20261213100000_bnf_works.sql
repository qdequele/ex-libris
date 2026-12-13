-- Works only the BnF describes.
--
-- The catalogue gains the editions of the BnF (data.bnf.fr dumps) Open Library does not have. Most
-- belong to no Open Library work: the ingestion gives them a work id of its own, `BNF` + 16
-- hexadecimal digits + `W` (WORK_ID_REGEX in packages/shared). Everything that took an Open Library
-- work id now takes a catalogue work id. The column stays `ol_work_id` and the work key `ol:<id>`:
-- both mean "a catalogue work", whoever describes it.

create function private.is_catalogue_work_id(p_work_id text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_work_id ~ '^(OL[0-9]+W|BNF[0-9a-f]{16}W)$';
$$;

revoke all on function private.is_catalogue_work_id(text) from public, anon;
-- Called by CHECK constraints, which run as the role that writes the row.
grant execute on function private.is_catalogue_work_id(text) to authenticated, service_role;

create or replace function private.is_valid_work_key(p_work_key text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_work_key ~ '^(ol:(OL[0-9]+W|BNF[0-9a-f]{16}W)|custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$';
$$;

alter table public.copies
  drop constraint copies_ol_work_id_check,
  add constraint copies_ol_work_id_check check (private.is_catalogue_work_id(ol_work_id));

alter table public.scan_items
  drop constraint scan_items_proposed_work_id_check,
  add constraint scan_items_proposed_work_id_check
    check (private.is_catalogue_work_id(proposed_work_id));

alter table public.catalogue_suggestions
  drop constraint catalogue_suggestions_ol_work_id_check,
  add constraint catalogue_suggestions_ol_work_id_check
    check (private.is_catalogue_work_id(ol_work_id));

-- ---------------------------------------------------------------------------------------------
-- commit_scan_session: unchanged but for the work id it accepts (was `^OL[0-9]+W$`)
-- ---------------------------------------------------------------------------------------------

create or replace function public.commit_scan_session(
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
      if v_work_id is null or not private.is_catalogue_work_id(v_work_id) then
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
