-- Phase 3 (2/3): loans and gifts of copies, accepting invitations, provenance, the library
-- document's loan fields, reading statistics per library.
--
-- A loan or gift attaches to a copy. `lend_copy` offers it:
-- - to a friend (`p_to_user_id`): `pending` until `respond_to_loan`;
-- - to a name (`p_to_name`, someone without the app): a loan is `active` at once, a gift is
--   `completed` at once (the copy stays in the library as `given_away`, for the history);
-- - to nobody yet: `pending` plus an invite (type loan / gift); `accept_invite` links and accepts it.
-- Active loan: copy `lent_out`, still in the lender's library, readable by the borrower and
-- searchable by the borrower's library (`borrower_household_id` of the document). Accepted gift:
-- the copy moves to the recipient's library (`home`), its custom book (if any) is copied there.
-- One open (pending or active) loan per copy. `copies.status` is no longer client-writable.
--
-- Errors:
--   42501 (403) not_authenticated, not_a_household_member
--   22023 (400) invalid_loan_type, invalid_recipient, not_a_friend, invalid_due_date,
--               invalid_note, own_invite
--   PT404       copy_not_found, loan_not_found, invite_not_found (see 20261211170000)
--   PT409       copy_not_available, invalid_loan_state, invite_already_used
--   PT410       invite_expired, invite_revoked

-- ---------------------------------------------------------------------------------------------
-- Constraints and indexes
-- ---------------------------------------------------------------------------------------------

create unique index loans_one_open_per_copy on public.loans (copy_id)
  where status in ('pending', 'active');
create index loans_from_household_id_idx on public.loans (from_household_id);
create index loans_to_user_id_idx on public.loans (to_user_id);
create index loans_to_household_id_idx on public.loans (to_household_id);
create index loans_active_due_date_idx on public.loans (due_date) where status = 'active';

-- ---------------------------------------------------------------------------------------------
-- copies: status is server-owned; a copy with an open loan does not change library
-- ---------------------------------------------------------------------------------------------

revoke insert, update on public.copies from authenticated;
grant insert (
  household_id, ol_work_id, ol_edition_id, isbn, custom_book_id, title_snapshot,
  authors_snapshot, cover_url_snapshot, location, added_via
) on public.copies to authenticated;
grant update (
  household_id, ol_work_id, ol_edition_id, isbn, custom_book_id, title_snapshot,
  authors_snapshot, cover_url_snapshot, location
) on public.copies to authenticated;

create function private.copy_has_open_loan(p_copy_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.loans l
    where l.copy_id = p_copy_id and l.status in ('pending', 'active')
  );
$$;

-- Security invoker: `current_user` is the role of the writer (`authenticated` for the app,
-- the owner inside the RPCs).
create function private.check_copy_move() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.household_id is distinct from old.household_id
    and current_user = 'authenticated'
    and private.copy_has_open_loan(old.id)
  then
    raise exception 'copy_not_available' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

create trigger copies_check_move before update of household_id on public.copies
  for each row execute function private.check_copy_move();

-- ---------------------------------------------------------------------------------------------
-- RLS: the borrower reads the copy and the loan that concern them
-- ---------------------------------------------------------------------------------------------

-- Copies lent (active loans) to the caller or to one of the caller's libraries.
create function private.my_borrowed_copy_ids() returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(l.copy_id), '{}')
  from public.loans l
  where l.status = 'active'
    and (
      l.to_user_id = (select auth.uid())
      or l.to_household_id = any(private.my_household_ids())
    );
$$;

-- Evaluated once per statement (initplan), not per row.
create policy copies_borrower_select on public.copies
  for select to authenticated
  using (id in (select unnest(private.my_borrowed_copy_ids())));

revoke insert, update, delete on public.loans from authenticated;
create policy loans_select on public.loans
  for select to authenticated
  using (
    private.is_household_member(from_household_id)
    or to_user_id = (select auth.uid())
    or (to_household_id is not null and private.is_household_member(to_household_id))
  );

-- ---------------------------------------------------------------------------------------------
-- Loan JSON (LoanSchema)
-- ---------------------------------------------------------------------------------------------

create function private.loan_json(p_loan public.loans, p_viewer uuid) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_loan.id,
    'type', p_loan.type,
    'status', p_loan.status,
    'copy_id', p_loan.copy_id,
    'book', jsonb_build_object(
      'title', p_loan.title_snapshot,
      'authors', to_jsonb(p_loan.authors_snapshot),
      'cover_url', p_loan.cover_url_snapshot,
      'work_key', p_loan.work_key
    ),
    'from_household_id', p_loan.from_household_id,
    'from_household_name', private.household_name(p_loan.from_household_id),
    'lender_user_id', p_loan.created_by,
    'lender_name', private.profile_name(p_loan.created_by),
    'to_user_id', p_loan.to_user_id,
    'borrower_name', coalesce(p_loan.to_name, private.profile_name(p_loan.to_user_id)),
    'to_household_id', p_loan.to_household_id,
    'to_household_name', private.household_name(p_loan.to_household_id),
    'due_date', p_loan.due_date,
    'started_at', p_loan.started_at,
    'ended_at', p_loan.ended_at,
    'created_at', p_loan.created_at,
    'note', p_loan.note,
    'overdue', p_loan.status = 'active' and p_loan.due_date is not null and p_loan.due_date < current_date,
    'direction', case
      when exists (
        select 1 from public.household_members m
        where m.household_id = p_loan.from_household_id and m.user_id = p_viewer
      ) then 'lent'
      else 'borrowed'
    end,
    'invite', (
      select private.invite_json(i)
      from public.invites i
      where i.loan_id = p_loan.id
        and p_loan.status = 'pending'
        and i.accepted_at is null and i.revoked_at is null
        and exists (
          select 1 from public.household_members m
          where m.household_id = p_loan.from_household_id and m.user_id = p_viewer
        )
      order by i.created_at desc
      limit 1
    )
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- Gift transfer, acceptance
-- ---------------------------------------------------------------------------------------------

-- Moves a copy to another library (accepted gift): `home`, no location, and a custom book is
-- copied into the new library (a copy only points to a custom book of its own library). The
-- reads and reviews stay with their members: they are keyed by work.
create function private.transfer_copy(p_copy_id uuid, p_household_id uuid) returns void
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
      household_id, title, authors, isbn, cover_path, spine_crop_path, source, created_by
    )
    select p_household_id, b.title, b.authors, b.isbn, b.cover_path, b.spine_crop_path, b.source,
      b.created_by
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

-- Accepts a pending loan / gift into a library: an active loan (copy `lent_out`), or a
-- completed gift (copy moved).
create function private.accept_loan(p_loan_id uuid, p_household_id uuid) returns public.loans
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_loan public.loans;
begin
  select * into v_loan from public.loans l where l.id = p_loan_id for update;
  perform 1 from public.copies c where c.id = v_loan.copy_id for update;
  if v_loan.type = 'loan' then
    update public.copies c set status = 'lent_out' where c.id = v_loan.copy_id;
    update public.loans l
    set status = 'active', started_at = now(), to_household_id = p_household_id
    where l.id = p_loan_id
    returning * into v_loan;
  else
    perform private.transfer_copy(v_loan.copy_id, p_household_id);
    update public.loans l
    set status = 'completed', started_at = now(), ended_at = now(), ended_by = l.to_user_id,
        to_household_id = p_household_id
    where l.id = p_loan_id
    returning * into v_loan;
  end if;
  return v_loan;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Lending RPCs
-- ---------------------------------------------------------------------------------------------

-- Lends or gives a copy of one of the caller's libraries. Returns { loan, invite }.
create function public.lend_copy(
  p_copy_id uuid,
  p_type text default 'loan',
  p_to_user_id uuid default null,
  p_to_name text default null,
  p_due_date date default null,
  p_note text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_copy public.copies;
  v_name text := nullif(btrim(coalesce(p_to_name, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_loan public.loans;
  v_invite public.invites;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if p_type is null or p_type not in ('loan', 'gift') then
    raise exception 'invalid_loan_type' using errcode = '22023';
  end if;
  select * into v_copy from public.copies c where c.id = p_copy_id for update;
  if not found or not private.is_household_member(v_copy.household_id) then
    raise exception 'copy_not_found' using errcode = 'PT404';
  end if;
  if v_copy.status <> 'home' or private.copy_has_open_loan(v_copy.id) then
    raise exception 'copy_not_available' using errcode = 'PT409';
  end if;
  if (p_to_user_id is not null and v_name is not null)
    or p_to_user_id = v_me
    or char_length(v_name) > 100
  then
    raise exception 'invalid_recipient' using errcode = '22023';
  end if;
  if p_to_user_id is not null and not private.are_friends(v_me, p_to_user_id) then
    raise exception 'not_a_friend' using errcode = '22023';
  end if;
  if p_due_date is not null and (p_type = 'gift' or p_due_date < current_date) then
    raise exception 'invalid_due_date' using errcode = '22023';
  end if;
  if char_length(v_note) > 500 then
    raise exception 'invalid_note' using errcode = '22023';
  end if;

  insert into public.loans (
    copy_id, type, from_household_id, to_user_id, to_name, status, due_date, note, created_by,
    title_snapshot, authors_snapshot, cover_url_snapshot, work_key, started_at, ended_at, ended_by
  )
  values (
    v_copy.id, p_type, v_copy.household_id, p_to_user_id, v_name,
    case when v_name is null then 'pending' when p_type = 'loan' then 'active' else 'completed' end,
    p_due_date, v_note, v_me,
    v_copy.title_snapshot, v_copy.authors_snapshot, v_copy.cover_url_snapshot, v_copy.work_key,
    case when v_name is not null then now() end,
    case when v_name is not null and p_type = 'gift' then now() end,
    case when v_name is not null and p_type = 'gift' then v_me end
  )
  returning * into v_loan;

  if v_name is not null then
    update public.copies c
    set status = case when p_type = 'loan' then 'lent_out' else 'given_away' end
    where c.id = v_copy.id;
  elsif p_to_user_id is null then
    insert into public.invites (created_by, type, household_id, loan_id)
    values (v_me, p_type, v_copy.household_id, v_loan.id)
    returning * into v_invite;
    update public.loans l set invite_id = v_invite.id where l.id = v_loan.id
    returning * into v_loan;
  end if;

  return jsonb_build_object(
    'loan', private.loan_json(v_loan, v_me),
    'invite', case when v_invite.id is not null then private.invite_json(v_invite) end
  );
exception
  when unique_violation then
    raise exception 'copy_not_available' using errcode = 'PT409';
end;
$$;

-- The recipient of a pending loan / gift accepts it (into `p_household_id`, default the active
-- library) or declines it. Answering again the same way returns the loan unchanged.
create function public.respond_to_loan(
  p_loan_id uuid,
  p_accept boolean,
  p_household_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_loan public.loans;
  v_household_id uuid;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  select * into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found or v_loan.to_user_id is distinct from v_me then
    raise exception 'loan_not_found' using errcode = 'PT404';
  end if;
  if v_loan.status <> 'pending' then
    if (p_accept and v_loan.status in ('active', 'completed', 'returned'))
      or (not p_accept and v_loan.status = 'declined')
    then
      return private.loan_json(v_loan, v_me);
    end if;
    raise exception 'invalid_loan_state' using errcode = 'PT409';
  end if;

  if p_accept then
    v_household_id := private.resolve_household(p_household_id);
    v_loan := private.accept_loan(v_loan.id, v_household_id);
  else
    update public.loans l set status = 'declined', ended_at = now(), ended_by = v_me
    where l.id = v_loan.id
    returning * into v_loan;
    update public.invites i set revoked_at = now()
    where i.loan_id = v_loan.id and i.accepted_at is null and i.revoked_at is null;
  end if;
  return private.loan_json(v_loan, v_me);
end;
$$;

-- The lender cancels a pending offer (its invite is revoked). Idempotent.
create function public.cancel_loan(p_loan_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_loan public.loans;
begin
  select * into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found or not private.is_household_member(v_loan.from_household_id) then
    raise exception 'loan_not_found' using errcode = 'PT404';
  end if;
  if v_loan.status = 'cancelled' then
    return private.loan_json(v_loan, v_me);
  end if;
  if v_loan.status <> 'pending' then
    raise exception 'invalid_loan_state' using errcode = 'PT409';
  end if;
  update public.loans l set status = 'cancelled', ended_at = now(), ended_by = v_me
  where l.id = v_loan.id
  returning * into v_loan;
  update public.invites i set revoked_at = now()
  where i.loan_id = v_loan.id and i.accepted_at is null and i.revoked_at is null;
  return private.loan_json(v_loan, v_me);
end;
$$;

-- Either side of an active loan marks it returned: the copy is `home` again. Idempotent.
create function public.return_loan(p_loan_id uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_loan public.loans;
begin
  select * into v_loan from public.loans l where l.id = p_loan_id for update;
  if not found or not (
    private.is_household_member(v_loan.from_household_id)
    or v_loan.to_user_id = v_me
    or (v_loan.to_household_id is not null and private.is_household_member(v_loan.to_household_id))
  ) then
    raise exception 'loan_not_found' using errcode = 'PT404';
  end if;
  if v_loan.status = 'returned' then
    return private.loan_json(v_loan, v_me);
  end if;
  if v_loan.status <> 'active' then
    raise exception 'invalid_loan_state' using errcode = 'PT409';
  end if;
  update public.copies c set status = 'home'
  where c.id = v_loan.copy_id and c.status = 'lent_out';
  update public.loans l set status = 'returned', ended_at = now(), ended_by = v_me
  where l.id = v_loan.id
  returning * into v_loan;
  return private.loan_json(v_loan, v_me);
end;
$$;

-- What I lent, what I borrowed, and the history (MyLoansSchema).
create function public.my_loans() returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select (select auth.uid()) as id, private.my_household_ids() as households
  )
  select jsonb_build_object(
    'lent', coalesce((
      select jsonb_agg(private.loan_json(l, me.id) order by l.created_at desc, l.id)
      from public.loans l
      where l.from_household_id = any(me.households) and l.status in ('pending', 'active')
    ), '[]'::jsonb),
    'borrowed', coalesce((
      select jsonb_agg(private.loan_json(l, me.id) order by l.created_at desc, l.id)
      from public.loans l
      where not (l.from_household_id = any(me.households))
        and (
          (l.to_user_id = me.id and l.status in ('pending', 'active'))
          or (l.status = 'active' and l.to_household_id = any(me.households))
        )
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(private.loan_json(h, me.id) order by h.ended_at desc nulls last, h.id)
      from (
        select l.* from public.loans l
        where l.status in ('returned', 'completed', 'cancelled', 'declined')
          and (
            l.from_household_id = any(me.households)
            or l.to_user_id = me.id
            or l.to_household_id = any(me.households)
          )
        order by l.ended_at desc nulls last, l.id
        limit 100
      ) h
    ), '[]'::jsonb)
  )
  from me;
$$;

-- Active loans of copies of the caller's libraries (photo search, copy screens).
create function public.copy_borrowers(p_copy_ids uuid[])
returns table (copy_id uuid, loan_id uuid, borrower_name text, since timestamptz, due_date date)
language sql
stable
security definer
set search_path = ''
as $$
  select l.copy_id, l.id, coalesce(l.to_name, private.profile_name(l.to_user_id)), l.started_at,
    l.due_date
  from public.loans l
  where l.copy_id = any(p_copy_ids)
    and l.status = 'active'
    and l.from_household_id = any(private.my_household_ids())
  order by l.copy_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- Accepting an invitation (all types)
-- ---------------------------------------------------------------------------------------------

-- household: join as member (display name of the profile), it becomes the active library.
-- friend: accepted friendship. loan / gift: the loan is linked to the caller and accepted into
-- `p_household_id` (default the active library); the lender becomes a friend.
-- Accepting an invitation one already accepted returns the same result (`already_accepted`).
create function public.accept_invite(p_token_or_code text, p_household_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_invite public.invites;
  v_loan public.loans;
  v_household_id uuid;
  v_name text;
begin
  if v_me is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  perform private.check_invite_throttle();
  v_invite := private.find_invite(p_token_or_code, true);
  if v_invite.id is null then
    return private.invite_not_found_response();
  end if;

  if v_invite.accepted_at is not null then
    if v_invite.accepted_by is distinct from v_me then
      raise exception 'invite_already_used' using errcode = 'PT409';
    end if;
    select * into v_loan from public.loans l where l.id = v_invite.loan_id;
    return jsonb_build_object(
      'invite_id', v_invite.id,
      'type', v_invite.type,
      'already_accepted', true,
      'household_id', case when v_invite.type = 'household' then v_invite.household_id
        else v_loan.to_household_id end,
      'loan_id', v_invite.loan_id,
      'friend_user_id', v_invite.created_by
    );
  end if;
  if v_invite.created_by = v_me then
    raise exception 'own_invite' using errcode = '22023';
  end if;
  if v_invite.revoked_at is not null then
    raise exception 'invite_revoked' using errcode = 'PT410';
  end if;
  if v_invite.expires_at <= now() then
    raise exception 'invite_expired' using errcode = 'PT410';
  end if;

  if v_invite.type = 'household' then
    -- The inviter must still belong to the library.
    if not exists (
      select 1 from public.household_members m
      where m.household_id = v_invite.household_id and m.user_id = v_invite.created_by
    ) then
      raise exception 'invite_revoked' using errcode = 'PT410';
    end if;
    perform 1 from public.households h where h.id = v_invite.household_id for update;
    if not exists (
      select 1 from public.household_members m
      where m.household_id = v_invite.household_id and m.user_id = v_me
    ) then
      select p.display_name into v_name from public.profiles p where p.id = v_me;
      insert into public.household_members (household_id, user_id, display_name, role, is_managed)
      values (v_invite.household_id, v_me, coalesce(v_name, 'Lecteur'), 'member', false);
    end if;
    update public.profiles p set active_household_id = v_invite.household_id where p.id = v_me;
    v_household_id := v_invite.household_id;
  elsif v_invite.type = 'friend' then
    perform private.befriend(v_invite.created_by, v_me);
  else
    select * into v_loan from public.loans l where l.id = v_invite.loan_id for update;
    if v_loan.id is null or v_loan.status <> 'pending'
      or (v_loan.to_user_id is not null and v_loan.to_user_id <> v_me)
    then
      raise exception 'invite_revoked' using errcode = 'PT410';
    end if;
    v_household_id := private.resolve_household(p_household_id);
    if v_household_id = v_loan.from_household_id then
      raise exception 'own_invite' using errcode = '22023';
    end if;
    update public.loans l set to_user_id = v_me where l.id = v_loan.id;
    perform private.befriend(v_invite.created_by, v_me);
    v_loan := private.accept_loan(v_loan.id, v_household_id);
  end if;

  update public.invites i set accepted_by = v_me, accepted_at = now() where i.id = v_invite.id;

  return jsonb_build_object(
    'invite_id', v_invite.id,
    'type', v_invite.type,
    'already_accepted', false,
    'household_id', v_household_id,
    'loan_id', v_invite.loan_id,
    'friend_user_id', v_invite.created_by
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Provenance
-- ---------------------------------------------------------------------------------------------

alter table public.copy_events
  add column loan_id uuid references public.loans (id) on delete set null,
  -- Names at the time of the event: libraries (shown when they no longer exist) and people.
  add column from_household_name text,
  add column to_household_name text,
  add column from_person_name text,
  add column to_person_name text;

create function private.copy_event_names() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Events of one transaction (accepting a gift writes several) keep their order.
  if new.at = now() then
    new.at := clock_timestamp();
  end if;
  new.from_household_name := coalesce(new.from_household_name, private.household_name(new.from_household_id));
  new.to_household_name := coalesce(new.to_household_name, private.household_name(new.to_household_id));
  if new.type = 'added' then
    new.to_person_name := coalesce(new.to_person_name, private.profile_name(new.created_by));
  end if;
  return new;
end;
$$;

create trigger copy_events_names before insert on public.copy_events
  for each row execute function private.copy_event_names();

-- lent / returned / given (+ received for a recipient with a library) from the loan states.
create function private.record_loan_events() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text := case when tg_op = 'UPDATE' then old.status end;
  v_lender text := private.profile_name(new.created_by);
  v_recipient text := coalesce(new.to_name, private.profile_name(new.to_user_id));
begin
  if new.status is not distinct from v_old then
    return null;
  end if;
  if new.status = 'active' then
    insert into public.copy_events (
      copy_id, type, from_household_id, to_household_id, from_person_name, to_person_name, loan_id
    ) values (
      new.copy_id, 'lent', new.from_household_id, new.to_household_id, v_lender, v_recipient, new.id
    );
  elsif new.status = 'returned' and v_old = 'active' then
    insert into public.copy_events (
      copy_id, type, from_household_id, to_household_id, from_person_name, to_person_name, loan_id
    ) values (
      new.copy_id, 'returned', new.to_household_id, new.from_household_id, v_recipient, v_lender, new.id
    );
  elsif new.status = 'completed' then
    insert into public.copy_events (
      copy_id, type, from_household_id, to_household_id, from_person_name, to_person_name, loan_id
    ) values (
      new.copy_id, 'given', new.from_household_id, new.to_household_id, v_lender, v_recipient, new.id
    );
    if new.to_household_id is not null then
      insert into public.copy_events (
        copy_id, type, from_household_id, to_household_id, from_person_name, to_person_name, loan_id
      ) values (
        new.copy_id, 'received', new.from_household_id, new.to_household_id, v_lender, v_recipient, new.id
      );
    end if;
  end if;
  return null;
end;
$$;

create trigger loans_record_events after insert or update of status on public.loans
  for each row execute function private.record_loan_events();

-- The timeline of a copy, for its library or its borrower: names only (CopyProvenanceSchema).
create function public.copy_provenance(p_copy_id uuid) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.copies c
    where c.id = p_copy_id
      and (
        private.is_household_member(c.household_id)
        or c.id = any(private.my_borrowed_copy_ids())
      )
  ) then
    raise exception 'copy_not_found' using errcode = 'PT404';
  end if;
  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'type', e.type,
        'at', e.at,
        'loan_id', e.loan_id,
        'loan_type', l.type,
        'from', jsonb_build_object(
          'household_name', coalesce(hf.name, e.from_household_name),
          'person_name', e.from_person_name
        ),
        'to', jsonb_build_object(
          'household_name', coalesce(ht.name, e.to_household_name),
          'person_name', e.to_person_name
        )
      )
      order by e.at, case e.type when 'given' then 0 when 'received' then 1 else 0 end, e.id
    )
    from public.copy_events e
    left join public.loans l on l.id = e.loan_id
    left join public.households hf on hf.id = e.from_household_id
    left join public.households ht on ht.id = e.to_household_id
    where e.copy_id = p_copy_id
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Library document: loan fields (LibraryDocSchema), sync of loan changes
-- ---------------------------------------------------------------------------------------------

create or replace function private.library_document(p_copy_id uuid) returns jsonb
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
    'borrower_name', case when l.id is not null
      then coalesce(l.to_name, private.profile_name(l.to_user_id)) end,
    'owner_library_name', private.household_name(c.household_id),
    'loan_id', l.id,
    'loan_type', l.type,
    'loan_status', l.status,
    'lender_name', case when l.id is not null then private.profile_name(l.created_by) end,
    'borrower_household_id', case when l.status = 'active' then l.to_household_id end,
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

-- A copy moving to another library (gift) is queued for both libraries, so a user of either
-- waiting on `sync-library` sees the change.
create or replace function private.enqueue_copy_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    insert into private.library_outbox (copy_id, household_id) values (old.id, old.household_id);
  else
    insert into private.library_outbox (copy_id, household_id) values (new.id, new.household_id);
    if tg_op = 'UPDATE' and old.household_id is distinct from new.household_id then
      insert into private.library_outbox (copy_id, household_id) values (old.id, old.household_id);
    end if;
  end if;
  return null;
end;
$$;

-- Loan changes: queued for the lender's and the borrower's libraries.
create function private.enqueue_loan_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_loan public.loans := case when tg_op = 'DELETE' then old else new end;
begin
  insert into private.library_outbox (copy_id, household_id)
  select v_loan.copy_id, h
  from unnest(array[v_loan.from_household_id, v_loan.to_household_id,
    case when tg_op = 'UPDATE' then old.to_household_id end]) h
  where h is not null
  group by h;
  return null;
end;
$$;

create trigger loans_enqueue_sync after insert or update or delete on public.loans
  for each row execute function private.enqueue_loan_sync();

-- A renamed library: `owner_library_name` of its copies.
create function private.enqueue_household_rename_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.library_outbox (copy_id, household_id)
  select c.id, c.household_id from public.copies c where c.household_id = new.id;
  return null;
end;
$$;

create trigger households_enqueue_rename_sync after update of name on public.households
  for each row when (old.name is distinct from new.name)
  execute function private.enqueue_household_rename_sync();

-- A renamed user: `borrower_name` / `lender_name` of the copies of their open loans.
create function private.enqueue_profile_rename_sync() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.library_outbox (copy_id, household_id)
  select l.copy_id, l.from_household_id
  from public.loans l
  where l.status in ('pending', 'active') and (l.to_user_id = new.id or l.created_by = new.id);
  return null;
end;
$$;

create trigger profiles_enqueue_rename_sync after update of display_name on public.profiles
  for each row when (old.display_name is distinct from new.display_name)
  execute function private.enqueue_profile_rename_sync();

-- Every existing document gets the new fields.
insert into private.library_outbox (copy_id, household_id)
select c.id, c.household_id from public.copies c;

-- ---------------------------------------------------------------------------------------------
-- Reading statistics of a library
-- ---------------------------------------------------------------------------------------------

-- Per member (account or managed) of the library: how many of its works (distinct work keys of
-- the copies not given away) they have read / are reading / want to read (ReadingStatsSchema).
create function public.library_reading_stats(p_household_id uuid default null) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with h as (
    select private.resolve_household(p_household_id) as id
  ),
  works as (
    select distinct c.work_key
    from public.copies c, h
    where c.household_id = h.id and c.status <> 'given_away'
  ),
  total as (
    select count(*)::integer as n from works
  ),
  counts as (
    select r.member_id,
      count(*) filter (where r.status = 'read')::integer as read_count,
      count(*) filter (where r.status = 'reading')::integer as reading_count,
      count(*) filter (where r.status = 'to_read')::integer as to_read_count
    from public.reads r
    join public.household_members m on m.id = r.member_id
    join h on m.household_id = h.id
    join works w on w.work_key = r.work_key
    group by r.member_id
  )
  select jsonb_build_object(
    'household_id', h.id,
    'works_count', total.n,
    'members', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'member_id', m.id,
          'user_id', m.user_id,
          'display_name', m.display_name,
          'is_managed', m.is_managed,
          'role', m.role,
          'read_count', coalesce(s.read_count, 0),
          'reading_count', coalesce(s.reading_count, 0),
          'to_read_count', coalesce(s.to_read_count, 0),
          'read_percent', case when total.n = 0 then 0
            else round(100.0 * coalesce(s.read_count, 0) / total.n, 1) end
        )
        order by m.role = 'owner' desc, m.is_managed, m.created_at, m.id
      )
      from public.household_members m
      left join counts s on s.member_id = m.id
      where m.household_id = h.id
    ), '[]'::jsonb)
  )
  from h, total;
$$;

-- ---------------------------------------------------------------------------------------------
-- Storage: covers and spine crops of a copy outside one's library folder
-- ---------------------------------------------------------------------------------------------
-- A custom book's visuals live in its original library's folder. A borrower (active loan) and a
-- gift recipient (the copied custom book keeps the paths) may read the objects their copies
-- point to.

create index custom_books_cover_path_idx on public.custom_books (cover_path)
  where cover_path is not null;
create index custom_books_spine_crop_path_idx on public.custom_books (spine_crop_path)
  where spine_crop_path is not null;
create index copies_cover_url_snapshot_idx on public.copies (cover_url_snapshot)
  where cover_url_snapshot is not null and cover_url_snapshot not like 'http%';

create function private.can_read_copy_visual(p_name text) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.custom_books b
    where (b.cover_path = p_name or b.spine_crop_path = p_name)
      and private.is_household_member(b.household_id)
  )
  or exists (
    select 1 from public.copies c
    left join public.custom_books b on b.id = c.custom_book_id
    where c.id = any(private.my_borrowed_copy_ids())
      and (c.cover_url_snapshot = p_name or b.cover_path = p_name or b.spine_crop_path = p_name)
  );
$$;

create policy copy_visuals_select on storage.objects
  for select to authenticated
  using (bucket_id in ('scans', 'covers') and private.can_read_copy_visual(name));

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------

revoke all on function
  public.lend_copy(uuid, text, uuid, text, date, text),
  public.respond_to_loan(uuid, boolean, uuid),
  public.cancel_loan(uuid),
  public.return_loan(uuid),
  public.my_loans(),
  public.copy_borrowers(uuid[]),
  public.accept_invite(text, uuid),
  public.copy_provenance(uuid),
  public.library_reading_stats(uuid)
from public, anon;

grant execute on function
  public.lend_copy(uuid, text, uuid, text, date, text),
  public.respond_to_loan(uuid, boolean, uuid),
  public.cancel_loan(uuid),
  public.return_loan(uuid),
  public.my_loans(),
  public.copy_borrowers(uuid[]),
  public.accept_invite(text, uuid),
  public.copy_provenance(uuid),
  public.library_reading_stats(uuid)
to authenticated, service_role;

revoke all on function
  private.copy_has_open_loan(uuid),
  private.check_copy_move(),
  private.my_borrowed_copy_ids(),
  private.loan_json(public.loans, uuid),
  private.transfer_copy(uuid, uuid),
  private.accept_loan(uuid, uuid),
  private.copy_event_names(),
  private.record_loan_events(),
  private.enqueue_loan_sync(),
  private.enqueue_household_rename_sync(),
  private.enqueue_profile_rename_sync(),
  private.can_read_copy_visual(text)
from public;

grant execute on function
  private.copy_has_open_loan(uuid),
  private.my_borrowed_copy_ids(),
  private.can_read_copy_visual(text)
to authenticated, service_role;

notify pgrst, 'reload schema';
