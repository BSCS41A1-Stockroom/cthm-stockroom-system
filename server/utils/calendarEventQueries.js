"use strict";

// Calendar event feed used by listEvents in controllers/calendarController.js
// (GET /api/calendar/events: the professor Dashboard and Calendar, reloaded on every
// realtime change to borrow requests, authorizations and calendar events).
// baseline: the original SQL, copied exactly from calendarController.js on 2026-12-22 (round 4).
//   Kept for the benchmarks; do not edit it. Parameters: $1 staff scope, $2 department.
//   It returns every event ever stored. Events are never pruned: each returned request keeps
//   its borrowing event and one event per return batch, so the feed grows with history.
// optimized (2026-12-22, round 4): $3 from and $4 to (inclusive dates, either may be NULL). With both
//   NULL it returns exactly what the baseline returns; with a window it returns exactly the
//   baseline's rows inside the window, in the same order. The pages only show events inside
//   the window they ask for. The department check on the borrow request is an EXISTS on its
//   primary key instead of a LEFT JOIN (same rows: at most one request per event).
//   Measured in server/benchmarks/appQueries.js (experiment "calendar-events").

const baseline = `SELECT events.*, rooms.name AS room_name
         FROM calendar_events events
         LEFT JOIN laboratory_rooms rooms ON rooms.id = events.room_id
         LEFT JOIN borrow_requests request ON request.id=events.borrow_request_id
        WHERE ($1::boolean=false OR (events.room_id IS NULL AND events.borrow_request_id IS NULL)
          OR rooms.department_id=$2::bigint OR request.department_id=$2::bigint)
        ORDER BY events.event_date, events.start_time NULLS FIRST, events.id`;

const optimized = `SELECT events.*, rooms.name AS room_name
         FROM public.calendar_events events
         LEFT JOIN public.laboratory_rooms rooms ON rooms.id = events.room_id
        WHERE ($3::date IS NULL OR events.event_date >= $3::date)
          AND ($4::date IS NULL OR events.event_date <= $4::date)
          AND ($1::boolean=false OR (events.room_id IS NULL AND events.borrow_request_id IS NULL)
          OR rooms.department_id=$2::bigint
          OR EXISTS (SELECT 1 FROM public.borrow_requests request
                      WHERE request.id=events.borrow_request_id AND request.department_id=$2::bigint))
        ORDER BY events.event_date, events.start_time NULLS FIRST, events.id`;

// What the optimized query must return for parameters [$1, $2, $3, $4]: the baseline's rows
// (run with $1, $2) restricted to the window, in the baseline's order. Used by the benchmark's
// correctness gate and the integration test; never by the app.
const reference = `SELECT * FROM (${baseline}) original
        WHERE ($3::date IS NULL OR original.event_date >= $3::date)
          AND ($4::date IS NULL OR original.event_date <= $4::date)
        ORDER BY original.event_date, original.start_time NULLS FIRST, original.id`;

const queries = Object.freeze({ baseline, optimized });

// For roles that may not see other people's borrowings (students, department heads): events
// not linked to a request, plus the user's own. $1 user id, $2 from, $3 to (NULL = no limit).
// The same rule as the database's calendar_read_authenticated policy (migration 054).
const ownEvents = `SELECT events.*, rooms.name AS room_name
         FROM public.calendar_events events
         LEFT JOIN public.laboratory_rooms rooms ON rooms.id = events.room_id
        WHERE ($2::date IS NULL OR events.event_date >= $2::date)
          AND ($3::date IS NULL OR events.event_date <= $3::date)
          AND (events.borrow_request_id IS NULL
          OR EXISTS (SELECT 1 FROM public.borrow_requests request
                      WHERE request.id=events.borrow_request_id AND request.user_id=$1::uuid))
        ORDER BY events.event_date, events.start_time NULLS FIRST, events.id`;

module.exports = { queries, reference, ownEvents };
