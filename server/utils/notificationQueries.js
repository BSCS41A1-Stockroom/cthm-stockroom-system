"use strict";

// Notification list used by listNotifications in controllers/notificationController.js
// (GET /api/notifications: every page load and after every realtime notification event).
// baseline: the original SQL, copied exactly from notificationController.js (lines 11-14
// before 2026-12-22). Kept for the benchmarks; do not edit it.
const baseline = `SELECT id, type, title, message, related_path, entity_type, entity_id, read_at, created_at,
              count(*) filter (where read_at is null) over()::integer AS unread_count
         FROM public.notifications WHERE recipient_user_id = $1
        ORDER BY created_at DESC, id DESC LIMIT 30`;

// optimized: the version the app runs since 2026-12-22. Same rows, same unread_count.
// The original window count "count(*) filter (...) over()" must see every notification of
// the recipient before LIMIT 30 can apply, so all of them are read and sorted. Here the
// newest 30 are read straight from the (recipient_user_id, created_at DESC, id DESC) index
// and the unread total is a separate scalar subquery, run once, that reads only the
// partial (recipient_user_id, created_at DESC) WHERE read_at IS NULL index.
const optimized = `SELECT id, type, title, message, related_path, entity_type, entity_id, read_at, created_at,
              (SELECT count(*) FROM public.notifications unread
                WHERE unread.recipient_user_id = $1 AND unread.read_at IS NULL)::integer AS unread_count
         FROM public.notifications WHERE recipient_user_id = $1
        ORDER BY created_at DESC, id DESC LIMIT 30`;

const queries = Object.freeze({ baseline, optimized });
module.exports = { queries };
