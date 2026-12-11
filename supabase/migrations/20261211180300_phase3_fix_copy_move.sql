-- Phase 3 security review, finding 13: a member could move a copy to another of their libraries
-- by a direct UPDATE of `copies.household_id`, skipping the custom book copy, the provenance and
-- the loan checks. The column is no longer writable by the API roles; `move_copy` does it.

revoke update (household_id) on public.copies from authenticated;

alter table public.copy_events drop constraint copy_events_type_check;
alter table public.copy_events add constraint copy_events_type_check
  check (type in ('added', 'lent', 'returned', 'given', 'received', 'moved'));

-- Moves a copy of one of my libraries to another of my libraries. The copy must be at home with
-- no open loan; it arrives `home` without location (its custom book is copied, as for a gift).
-- Returns the moved copy. Moving to its own library returns it unchanged.
create function public.move_copy(p_copy_id uuid, p_household_id uuid)
returns public.copies
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_copy public.copies;
  v_target uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_household_id is null then
    raise exception 'household_not_found' using errcode = 'PT404';
  end if;
  select * into v_copy from public.copies c where c.id = p_copy_id for update;
  if not found or not private.is_household_member(v_copy.household_id) then
    raise exception 'copy_not_found' using errcode = 'PT404';
  end if;
  v_target := private.resolve_household(p_household_id);
  if v_target = v_copy.household_id then
    return v_copy;
  end if;
  if v_copy.status <> 'home' or private.copy_has_open_loan(v_copy.id) then
    raise exception 'copy_not_available' using errcode = 'PT409';
  end if;

  perform private.transfer_copy(v_copy.id, v_target);
  insert into public.copy_events (copy_id, type, from_household_id, to_household_id)
  values (v_copy.id, 'moved', v_copy.household_id, v_target);
  select * into v_copy from public.copies c where c.id = p_copy_id;
  return v_copy;
end;
$$;

revoke all on function public.move_copy(uuid, uuid) from public, anon;
grant execute on function public.move_copy(uuid, uuid) to authenticated;
