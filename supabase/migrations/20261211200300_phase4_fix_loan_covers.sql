-- Phase 4 security re-check, loans and custom covers (regression of
-- `20261211200000_phase4_fix_snapshots_covers.sql`, item 5).
--
-- Loans store the public cover only (`private.public_cover`, trigger `loans_public_cover`), so
-- `loan_json` gave the lending library, and the borrower of an active loan, a null cover when the
-- copy's cover is a Storage path (custom cover), and the migration wiped existing loans' covers.
-- `loan_json` now reads the cover from the copy row (still in the lending library) for:
--   - the members of the lending library;
--   - the borrower of an active loan (`to_user_id`, and the members of `to_household_id`), who
--     already reads the copy itself (`borrowed_copy`, borrower documents);
-- everyone else (a requester whose request is not accepted, the recipient of a pending offer, a
-- past borrower) gets the stored public cover. The table keeps the public cover only: a borrower
-- or requester reading `loans` directly never gets a Storage path. Existing rows need no
-- restore: the members' and active borrowers' views read the copy.

-- The cover of a loan as `p_viewer` may see it.
create function private.loan_cover(p_loan public.loans, p_viewer uuid) returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when c.id is not null and (
      exists (
        select 1 from public.household_members m
        where m.household_id = p_loan.from_household_id and m.user_id = p_viewer
      )
      or (
        p_loan.status = 'active'
        and (
          p_loan.to_user_id = p_viewer
          or exists (
            select 1 from public.household_members m
            where m.household_id = p_loan.to_household_id and m.user_id = p_viewer
          )
        )
      )
    )
    then c.cover_url_snapshot
    else p_loan.cover_url_snapshot
  end
  from (select 1) x
  left join public.copies c
    on c.id = p_loan.copy_id and c.household_id = p_loan.from_household_id;
$$;

revoke all on function private.loan_cover(public.loans, uuid) from public;

create or replace function private.loan_json(p_loan public.loans, p_viewer uuid) returns jsonb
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
      'cover_url', private.loan_cover(p_loan, p_viewer),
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

notify pgrst, 'reload schema';
