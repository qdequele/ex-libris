-- Phase 3 security review, Storage reads derived from client-writable columns (finding 2):
-- `private.can_read_copy_visual` let a member read any object whose name they wrote into a custom
-- book of their own library (or into a copy they lent). Now:
--   - a visual is readable through a custom book only when the object's household prefix is the
--     book's server-owned origin library (`origin_household_id`, set only by
--     `private.transfer_copy` for a gift); its own library's folder is covered by the household
--     policies already;
--   - a borrower reads a borrowed copy's visuals only under the lending library's folder or the
--     custom book's origin library;
--   - the API roles cannot write a storage path under another library's folder into
--     `custom_books.cover_path` / `spine_crop_path` or `copies.cover_url_snapshot`
--     (`invalid_storage_path`, as the scan RPCs). That covers `add_copy(p_cover_url)` (security
--     invoker). Server-side functions (security definer) are trusted.

alter table public.custom_books add column origin_household_id uuid
  references public.households (id) on delete set null;
comment on column public.custom_books.origin_household_id is
  'Server-owned: the library a gifted custom book came from, whose Storage folder still holds its visuals.';
-- No column grant: the API roles cannot write it (insert / update grants are per column).

-- Custom books already received as a gift: the lending library of the last completed gift.
update public.custom_books b set origin_household_id = g.from_household_id
from public.copies c
cross join lateral (
  select l.from_household_id from public.loans l
  where l.copy_id = c.id and l.type = 'gift' and l.status = 'completed'
    and l.from_household_id is distinct from c.household_id
  order by l.ended_at desc nulls last
  limit 1
) g
where c.custom_book_id = b.id;

-- ---------------------------------------------------------------------------------------------
-- Writes: no storage path under another library's folder from the API roles
-- ---------------------------------------------------------------------------------------------

-- A value that is not a URL (`scheme://…`) is a Storage object name.
create function private.is_storage_path(p_value text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_value is not null and p_value !~ '^[A-Za-z][A-Za-z0-9+.-]*://';
$$;

-- Security invoker on purpose: `current_user` is the role of the statement (an API role for a
-- direct write or `add_copy`, the owner inside security definer functions).
create function private.check_visual_paths() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_paths text[];
  v_path text;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_table_name = 'custom_books' then
    v_paths := array[new.cover_path, new.spine_crop_path];
    if tg_op = 'UPDATE' then
      v_paths := array[
        case when new.cover_path is distinct from old.cover_path then new.cover_path end,
        case when new.spine_crop_path is distinct from old.spine_crop_path then new.spine_crop_path end
      ];
    end if;
  else
    v_paths := array[case when tg_op = 'INSERT'
      or new.cover_url_snapshot is distinct from old.cover_url_snapshot then new.cover_url_snapshot end];
  end if;
  foreach v_path in array v_paths loop
    if private.is_storage_path(v_path)
      and private.storage_object_household(v_path) is distinct from new.household_id
    then
      raise exception 'invalid_storage_path' using errcode = '22023';
    end if;
  end loop;
  return new;
end;
$$;

grant execute on function private.is_storage_path(text), private.check_visual_paths()
  to authenticated, service_role;

create trigger custom_books_check_visual_paths
  before insert or update of cover_path, spine_crop_path on public.custom_books
  for each row execute function private.check_visual_paths();
create trigger copies_check_visual_paths
  before insert or update of cover_url_snapshot on public.copies
  for each row execute function private.check_visual_paths();

-- ---------------------------------------------------------------------------------------------
-- Gift: the copied custom book remembers where its visuals live
-- ---------------------------------------------------------------------------------------------

create or replace function private.transfer_copy(p_copy_id uuid, p_household_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_copy public.copies;
  v_custom_id uuid;
begin
  select * into v_copy from public.copies c where c.id = p_copy_id for update;
  if v_copy.custom_book_id is not null then
    insert into public.custom_books (
      household_id, title, authors, isbn, cover_path, spine_crop_path, source, created_by,
      origin_household_id
    )
    select p_household_id, b.title, b.authors, b.isbn, b.cover_path, b.spine_crop_path, b.source,
      b.created_by,
      -- The folder of its visuals: the giving library's own, or the one it received them from.
      case
        when b.origin_household_id is not null
          and private.storage_object_household(coalesce(b.cover_path, b.spine_crop_path))
            = b.origin_household_id
        then b.origin_household_id
        else b.household_id
      end
    from public.custom_books b where b.id = v_copy.custom_book_id
    returning id into v_custom_id;
  end if;
  update public.copies c
  set household_id = p_household_id,
      custom_book_id = coalesce(v_custom_id, c.custom_book_id),
      status = 'home',
      location = null
  where c.id = p_copy_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------------------------

create or replace function private.can_read_copy_visual(p_name text) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    -- A gifted custom book of one of my libraries: its origin library's folder.
    select 1 from public.custom_books b
    where (b.cover_path = p_name or b.spine_crop_path = p_name)
      and b.origin_household_id is not null
      and private.storage_object_household(p_name) = b.origin_household_id
      and private.is_household_member(b.household_id)
  )
  or exists (
    -- A copy I borrow: the lending library's folder (or its custom book's origin library).
    select 1 from public.copies c
    left join public.custom_books b on b.id = c.custom_book_id
    where c.id = any(private.my_borrowed_copy_ids())
      and (c.cover_url_snapshot = p_name or b.cover_path = p_name or b.spine_crop_path = p_name)
      and (
        private.storage_object_household(p_name) = c.household_id
        or private.storage_object_household(p_name) = b.origin_household_id
      )
  );
$$;
