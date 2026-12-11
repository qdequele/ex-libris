-- Phase 3 security review, loans and invites of a member who left:
--   3. a member who leaves or is removed: their pending loans / gifts from that library are
--      cancelled and their pending invites for it revoked. accept_invite and respond_to_loan
--      require the creator to still be a member of the lending library. Active loans they
--      created belong to the library: they stay, and the lender-side notifications go to the
--      library's owner instead of the former member.
--   7. respond_to_loan refuses to accept into the lending library itself.
--   8. loan_returned goes to the other side of whoever marked the loan returned.

-- ---------------------------------------------------------------------------------------------
-- Who stands for the lender
-- ---------------------------------------------------------------------------------------------

-- The creator of the loan while they belong to the lending library, else its owner.
create function private.loan_lender_user(p_loan public.loans) returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select m.user_id from public.household_members m
     where m.household_id = p_loan.from_household_id and m.user_id = p_loan.created_by),
    (select m.user_id from public.household_members m
     where m.household_id = p_loan.from_household_id and m.role = 'owner' and m.user_id is not null)
  );
$$;

revoke all on function private.loan_lender_user(public.loans) from public;

-- Whether the creator of a loan still belongs to the lending library.
create function private.loan_creator_is_member(p_loan public.loans) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = p_loan.from_household_id and m.user_id = p_loan.created_by
  );
$$;

revoke all on function private.loan_creator_is_member(public.loans) from public;

-- ---------------------------------------------------------------------------------------------
-- 3. Departure: pending offers and invites of the former member are withdrawn
-- ---------------------------------------------------------------------------------------------

create function private.withdraw_departed_member_offers() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.user_id is null then
    return null;
  end if;
  update public.loans l
  set status = 'cancelled', ended_at = now(), ended_by = old.user_id
  where l.from_household_id = old.household_id and l.created_by = old.user_id
    and l.status = 'pending';
  update public.invites i set revoked_at = now()
  where i.household_id = old.household_id and i.created_by = old.user_id
    and i.accepted_at is null and i.revoked_at is null;
  return null;
end;
$$;

revoke all on function private.withdraw_departed_member_offers() from public;

create trigger household_members_withdraw_offers after delete on public.household_members
  for each row execute function private.withdraw_departed_member_offers();

-- accept_invite: the creator of a loan / gift invite must still belong to the lending library
-- (checked after the loan lock, which a concurrent departure also needs), and the household
-- branch checks its inviter after the library lock.
create or replace function public.accept_invite(p_token_or_code text, p_household_id uuid default null)
returns jsonb
language plpgsql
volatile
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
    perform 1 from public.households h where h.id = v_invite.household_id for update;
    -- The inviter must still belong to the library.
    if not exists (
      select 1 from public.household_members m
      where m.household_id = v_invite.household_id and m.user_id = v_invite.created_by
    ) then
      raise exception 'invite_revoked' using errcode = 'PT410';
    end if;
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
      or not private.loan_creator_is_member(v_loan)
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

-- respond_to_loan: the creator must still belong to the lending library (3), and the loan
-- cannot be accepted into the lending library itself (7).
create or replace function public.respond_to_loan(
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
    if not private.loan_creator_is_member(v_loan) then
      raise exception 'invalid_loan_state' using errcode = 'PT409';
    end if;
    v_household_id := private.resolve_household(p_household_id);
    if v_household_id = v_loan.from_household_id then
      raise exception 'own_invite' using errcode = '22023';
    end if;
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

-- ---------------------------------------------------------------------------------------------
-- Notifications: the lender side is the creator while a member, else the library's owner (3);
-- loan_returned goes to the side that did not end the loan (8).
-- ---------------------------------------------------------------------------------------------

create or replace function private.notify_loan_change() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text := case when tg_op = 'UPDATE' then old.status end;
  v_lender_side boolean;
begin
  if new.status is not distinct from v_old then
    return null;
  end if;

  if new.status = 'pending' and new.to_user_id is not null
    and (tg_op = 'INSERT' or old.to_user_id is null) and new.invite_id is null
  then
    perform private.notify_user(new.to_user_id, 'loan_received', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'from_name', private.profile_name(new.created_by),
      'book_title', new.title_snapshot,
      'due_date', new.due_date
    ));
  elsif v_old = 'pending' and new.status in ('active', 'completed') then
    perform private.notify_user(private.loan_lender_user(new), 'loan_accepted', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'by_name', private.profile_name(new.to_user_id),
      'book_title', new.title_snapshot
    ));
  elsif v_old = 'pending' and new.status = 'declined' then
    perform private.notify_user(private.loan_lender_user(new), 'loan_declined', jsonb_build_object(
      'loan_id', new.id,
      'loan_type', new.type,
      'by_name', private.profile_name(new.to_user_id),
      'book_title', new.title_snapshot
    ));
  elsif v_old = 'active' and new.status = 'returned' then
    v_lender_side := exists (
      select 1 from public.household_members m
      where m.household_id = new.from_household_id and m.user_id = new.ended_by
    );
    perform private.notify_user(
      case when v_lender_side then new.to_user_id else private.loan_lender_user(new) end,
      'loan_returned',
      jsonb_build_object(
        'loan_id', new.id,
        'by_name', private.profile_name(new.ended_by),
        'book_title', new.title_snapshot
      )
    );
  end if;
  return null;
end;
$$;
