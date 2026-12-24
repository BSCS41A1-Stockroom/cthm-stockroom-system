begin;
-- Who may read calendar events in the browser (Supabase), one rule per role:
--   professor, admin : every event
--   staff            : general events, and events of their department's rooms and requests
--   everyone else    : events not linked to a borrowing, and their own borrowings
-- Inactive accounts read nothing. The server applies the same rules in listEvents.
--
-- Replaces the rule of 013/053, which hid their department's borrowings from staff, and of 030,
-- which let students read every event. Works whether or not 030 and 053 were applied.
-- The helper calls are wrapped in (select ...) so each runs once per query (see 053).
drop policy if exists calendar_read_authenticated on public.calendar_events;
create policy calendar_read_authenticated on public.calendar_events for select to authenticated using (
  (select public.current_user_is_active())
  and (
    (select public.current_user_role()) in ('professor', 'admin')
    or (borrow_request_id is null and room_id is null)
    or (borrow_request_id is null and (select public.current_user_role()) <> 'staff')
    or exists (
      select 1 from public.borrow_requests request
       where request.id = calendar_events.borrow_request_id
         and (request.user_id = (select auth.uid())
           or ((select public.current_user_role()) = 'staff'
             and request.department_id = (select public.current_user_department_id())))
    )
    or ((select public.current_user_role()) = 'staff' and exists (
      select 1 from public.laboratory_rooms room
       where room.id = calendar_events.room_id
         and room.department_id = (select public.current_user_department_id())
    ))
  )
);

commit;
