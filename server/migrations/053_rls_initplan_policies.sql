begin;
-- Candidate from the 2026-12-22 round 5 benchmark (research/sql-optimization/README.md).
-- The browser reads calendar_events, inventory and laboratory_rooms directly through Supabase,
-- so every read is filtered by their SELECT policy. The helpers current_user_role(),
-- current_user_department_id() and current_user_is_active() are SECURITY DEFINER SQL
-- functions: PostgreSQL cannot inline them, so a policy that calls them directly runs them
-- (one profiles lookup each) for every row it checks. Written as (select ...), each call
-- becomes an InitPlan that runs once per query.
-- The values cannot differ: the functions are STABLE and auth.uid() is fixed for a request.
--
-- The rules are exactly the policies on the live database read on 2026-12-22 (pg_policies),
-- with each helper call wrapped and nothing else changed. NOTE: calendar_read_authenticated is
-- the live rule from migration 013; migration 030's version is in this repository but is not
-- on the live database (030 restricts only staff, so it would let students read every event).
-- Applying this file after 030 replaces 030's calendar rule with the live one; decide which
-- rule is intended before applying either.
--
-- profiles_read_self is deliberately left as it is. The browser's only read of profiles is the
-- user's own row by primary key: one row reaches the policy, user_id = auth.uid() is true and
-- the role helper never runs. Wrapped, that read measured slightly slower (0.84x and 0.93x at
-- 100,000 requests, about +0.05 ms), so there is nothing to gain.

drop policy if exists calendar_read_authenticated on public.calendar_events;
create policy calendar_read_authenticated on public.calendar_events for select to authenticated using (
  (select public.current_user_is_active())
  and (
    borrow_request_id is null
    or (select public.current_user_role()) in ('professor', 'admin')
    or exists (
      select 1 from public.borrow_requests request
       where request.id = calendar_events.borrow_request_id and request.user_id = (select auth.uid())
    )
  )
);

drop policy if exists inventory_read_authenticated on public.inventory;
create policy inventory_read_authenticated on public.inventory for select to authenticated using (
  (select public.current_user_role()) <> 'staff' or exists (
    select 1 from public.laboratory_rooms room
     where room.id = inventory.room_id and room.department_id = (select public.current_user_department_id())
  )
);

drop policy if exists rooms_read_authenticated on public.laboratory_rooms;
create policy rooms_read_authenticated on public.laboratory_rooms for select to authenticated using (
  (select public.current_user_role()) <> 'staff' or department_id = (select public.current_user_department_id())
);

commit;
