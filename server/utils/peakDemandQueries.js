"use strict";

// Exact original from inventoryCommitments.js (before 2026-12-08). Kept unchanged so the
// benchmarks compare against the original; the app now runs `events` below.
const baseline = `WITH returned AS (
       SELECT request_id, inventory_id,
              SUM(good_quantity + damaged_quantity + missing_quantity)::bigint AS accounted
         FROM public.borrowing_return_items
        WHERE inventory_id = $1
        GROUP BY request_id, inventory_id
     ), commitments AS (
       SELECT request.id, request.status, request.borrow_date, request.return_date,
              COALESCE(returned.accounted, 0)::bigint AS accounted,
              item.quantity::bigint AS requested_quantity,
              CASE WHEN request.status = 'Borrowed'
                THEN GREATEST(item.quantity - COALESCE(returned.accounted, 0), 0)
                ELSE item.quantity END::bigint AS quantity
         FROM public.borrow_request_items item
         JOIN public.borrow_requests request ON request.id = item.request_id
         LEFT JOIN returned ON returned.request_id = item.request_id AND returned.inventory_id = item.inventory_id
        WHERE item.inventory_id = $1
          AND ($2::bigint IS NULL OR request.id <> $2::bigint)
          AND request.status IN ('Pending', 'Validated', 'Approved', 'Borrowed')
          AND (request.status = 'Borrowed' OR request.borrow_date >= (now() AT TIME ZONE 'Asia/Manila')::date)
     ), candidate_dates AS (
       SELECT DISTINCT borrow_date AS date FROM commitments WHERE status <> 'Borrowed'
     )
     SELECT
       COALESCE((SELECT SUM(quantity) FROM commitments WHERE status = 'Borrowed'), 0)::bigint AS borrowed,
       COALESCE((SELECT MAX((SELECT COALESCE(SUM(quantity), 0) FROM commitments active
         WHERE active.status <> 'Borrowed' AND active.borrow_date <= candidate.date
           AND active.return_date >= candidate.date)) FROM candidate_dates candidate), 0)::bigint AS scheduled_peak,
       COALESCE((SELECT bool_or(quantity < 0 OR requested_quantity <= 0
         OR accounted < 0 OR accounted > requested_quantity) FROM commitments), false) AS has_invalid_quantity`;

const prefix = baseline.slice(0, baseline.indexOf('     ), candidate_dates AS ('));
// Evaluate the running total at exactly the original candidate start dates.
// Zero events keep candidate dates even for malformed backwards intervals;
// backwards intervals never satisfy the original inclusive-range predicate.
const events = `${prefix}
     ), demand_events AS (
       SELECT borrow_date AS date, quantity::numeric AS delta, true AS is_candidate
       FROM commitments WHERE status <> 'Borrowed' AND return_date >= borrow_date
       UNION ALL
       SELECT return_date + 1 AS date, -quantity::numeric AS delta, false AS is_candidate
       FROM commitments WHERE status <> 'Borrowed' AND return_date >= borrow_date
       UNION ALL
       SELECT borrow_date AS date, 0::numeric AS delta, true AS is_candidate
       FROM commitments WHERE status <> 'Borrowed'
     ), daily_changes AS (
       SELECT date, SUM(delta) AS delta, bool_or(is_candidate) AS is_candidate
       FROM demand_events GROUP BY date
     ), running_demand AS (
       SELECT date, is_candidate,
              SUM(delta) OVER (ORDER BY date ROWS UNBOUNDED PRECEDING) AS quantity
       FROM daily_changes
     )
     SELECT
       COALESCE((SELECT SUM(quantity) FROM commitments WHERE status = 'Borrowed'), 0)::bigint AS borrowed,
       COALESCE((SELECT MAX(quantity) FROM running_demand WHERE is_candidate), 0)::bigint AS scheduled_peak,
       COALESCE((SELECT bool_or(quantity < 0 OR requested_quantity <= 0
         OR accounted < 0 OR accounted > requested_quantity) FROM commitments), false) AS has_invalid_quantity`;

const queries = Object.freeze({baseline, events});
function forSchema(strategy, schema) {
  if (!Object.hasOwn(queries,strategy)) throw new TypeError('Unknown peak-demand strategy');
  if (schema!=='pg_temp' && !/^lmo_sql_bench_[a-f0-9]{16}$/.test(schema)) throw new TypeError('Invalid research schema');
  return queries[strategy].replaceAll('public.', '"'+schema+'".');
}
module.exports = {queries, forSchema};
