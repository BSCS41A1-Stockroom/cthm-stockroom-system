"use strict";
// Reads the browser makes directly through Supabase (supabase-js -> PostgREST), not SQL that
// the app server runs. Added on 2026-12-22 (round 5). They run as the signed-in user, so each
// table's row-level security policy filters every row they read.
//
// The SQL is modelled on the read query PostgREST 12 generates: the selected rows are built
// into one JSON body inside the database (json_agg) and returned with a row count. Filters and
// ordering are the ones each page passes to supabase-js. PostgREST also sets the role and the
// JWT claims in the same transaction; the benchmark sets them once per workload instead.
const wrap = (source) => `WITH pgrst_source AS (${source})
SELECT null::bigint AS total_result_set, pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body,
       nullif(current_setting('response.headers', true), '') AS response_headers,
       nullif(current_setting('response.status', true), '') AS response_status, '' AS response_inserted
  FROM (SELECT * FROM pgrst_source) _postgrest_t`;

// Student and admin calendars (client/src/pages/student/Calendar.jsx, pages/admin/Calendar.jsx):
// before, every event ordered by date; after, events from the first date the page can show.
const calendarAll = `SELECT public.calendar_events.* FROM public.calendar_events ORDER BY public.calendar_events.event_date ASC`;
const calendar = Object.freeze({
  baseline: wrap(calendarAll),
  optimized: wrap(`SELECT public.calendar_events.* FROM public.calendar_events
 WHERE public.calendar_events.event_date >= $1::date ORDER BY public.calendar_events.event_date ASC`),
});
// What the windowed read must return: the original read's rows from that date on.
const calendarReference = wrap(`SELECT original.* FROM (${calendarAll}) original
 WHERE original.event_date >= $1::date ORDER BY original.event_date ASC`);

// Inventory list (pages/student/Borrowing.jsx, pages/admin/Inventory.jsx): select * order by id.
const inventoryRead = wrap(`SELECT public.inventory.* FROM public.inventory ORDER BY public.inventory.id ASC`);
// Active rooms (pages/admin/Calendar.jsx): select * where is_active order by name.
const roomsRead = wrap(`SELECT public.laboratory_rooms.* FROM public.laboratory_rooms
 WHERE public.laboratory_rooms.is_active = $1::boolean ORDER BY public.laboratory_rooms.name ASC`);
// Own profile at sign-in (auth/AuthContext.jsx), with the columns the synthetic schema has.
const profileRead = wrap(`SELECT public.profiles.user_id, public.profiles.role, public.profiles.full_name,
       public.profiles.department_id, public.profiles.is_active
  FROM public.profiles WHERE public.profiles.user_id = $1::uuid`);

// The policy experiments send the same request before and after; only the policy changes.
const same = (sql) => Object.freeze({baseline: sql, optimized: sql});
module.exports = {
  calendar, calendarReference,
  inventory: same(inventoryRead), rooms: same(roomsRead), profile: same(profileRead),
};
