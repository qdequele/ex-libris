-- Phase 4 security re-check, friend request cooldown.
--
-- `remove_friend` also deletes a pending request (either direction), so withdrawing one's own
-- request through it skipped the 24-hour cooldown of `cancel_friend_request`
-- (`20261211200200_phase4_fix_people.sql`). When it deletes the caller's own pending outgoing
-- request, it now records the withdrawal exactly as `cancel_friend_request` does.

-- Ends a friendship or a pending request (either direction). True when one was removed. Open
-- loans are unchanged.
create or replace function public.remove_friend(p_user_id uuid) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_count integer;
  v_own_request boolean;
begin
  with removed as (
    delete from public.friendships f
    where least(f.user_a, f.user_b) = least(v_me, p_user_id)
      and greatest(f.user_a, f.user_b) = greatest(v_me, p_user_id)
    returning f.user_a, f.status
  )
  select count(*), coalesce(bool_or(r.user_a = v_me and r.status = 'pending'), false)
  into v_count, v_own_request
  from removed r;
  if v_own_request then
    insert into private.friend_request_cancels (from_user, to_user) values (v_me, p_user_id)
    on conflict (from_user, to_user) do update set at = now();
  end if;
  return v_count > 0;
end;
$$;

notify pgrst, 'reload schema';
