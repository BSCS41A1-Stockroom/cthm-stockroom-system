"use strict";

// Return-deadline reminder query used by processUpcomingDeadlines in
// controllers/overdueController.js (daily job /api/jobs/overdue).
// baseline: the original SQL, copied exactly from overdueController.js (lines 135-161
// before 2026-12-22). Kept for the benchmarks; do not edit it.
const baseline = `SELECT request.id, request.user_id, due.event_date::text AS due_date,
              (due.event_date - (now() AT TIME ZONE 'Asia/Manila')::date)::integer AS days_remaining,
              outstanding.units_outstanding
         FROM public.borrow_requests request
         JOIN public.calendar_events due
           ON due.borrow_request_id = request.id AND due.event_type = 'return_due'
         JOIN LATERAL (
           SELECT COALESCE(SUM(items.quantity - COALESCE(returned.accounted, 0)), 0)::integer AS units_outstanding
             FROM public.borrow_request_items items
             LEFT JOIN (
               SELECT request_id, inventory_id,
                      SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted
                 FROM public.borrowing_return_items
                GROUP BY request_id, inventory_id
             ) returned ON returned.request_id = items.request_id
                       AND returned.inventory_id = items.inventory_id
            WHERE items.request_id = request.id
         ) outstanding ON true
        WHERE request.status = 'Borrowed'
          AND request.user_id IS NOT NULL
          AND due.event_date BETWEEN (now() AT TIME ZONE 'Asia/Manila')::date
                                 AND (now() AT TIME ZONE 'Asia/Manila')::date + 3
          AND outstanding.units_outstanding > 0
        ORDER BY request.id
        FOR UPDATE OF request`;

// The app runs the baseline: with migration 050 the planner already uses the per-item
// access path, and this rewrite was not faster (research/sql-optimization/README.md).
// optimized: measured alternative, kept for the benchmarks. It is the original with only the
// return-history subquery replaced: returns are summed for each request item through the
// (request_id, inventory_id) index instead of grouping the whole table.
const allReturnHistory = `             LEFT JOIN (
               SELECT request_id, inventory_id,
                      SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted
                 FROM public.borrowing_return_items
                GROUP BY request_id, inventory_id
             ) returned ON returned.request_id = items.request_id
                       AND returned.inventory_id = items.inventory_id`;
if (baseline.split(allReturnHistory).length !== 2) throw new Error("deadlineReminderQueries: return-history subquery not found");
const optimized = baseline.replace(allReturnHistory, () => `             LEFT JOIN LATERAL (
               SELECT SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted
                 FROM public.borrowing_return_items history
                WHERE history.request_id = items.request_id
                  AND history.inventory_id = items.inventory_id
             ) returned ON true`);

const queries = Object.freeze({ baseline, optimized });
module.exports = { queries };
