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

// Round 8 (2026-12-23): `events` for several items in one statement. $1 is an array of
// inventory ids, $2 the request to leave out. Each item gets the row `events` returns for it
// alone: the same commitments, filtered by item instead of by one id, and the running total
// restarted per item (PARTITION BY). Items without commitments get zeros, as `events` does.
// One row per distinct id, as text, in id order.
// Each request line looks its request up by primary key (the LATERAL subquery; OFFSET 0 keeps
// the planner from merging it into a plain join), which is the plan `events` uses for one item.
// As a plain join, from three items on the planner estimated too few active requests and chose
// to scan and hash every active request instead (about 31,000 rows on the 100,000-request
// benchmark data): slower than the separate single-item queries for 3 and 4 items.
const byInventory = `WITH wanted AS (
       SELECT DISTINCT inventory_id FROM unnest($1::bigint[]) AS wanted(inventory_id)
     ), returned AS (
       SELECT request_id, inventory_id,
              SUM(good_quantity + damaged_quantity + missing_quantity)::bigint AS accounted
         FROM public.borrowing_return_items
        WHERE inventory_id = ANY($1::bigint[])
        GROUP BY request_id, inventory_id
     ), commitments AS (
       SELECT item.inventory_id, request.id, request.status, request.borrow_date, request.return_date,
              COALESCE(returned.accounted, 0)::bigint AS accounted,
              item.quantity::bigint AS requested_quantity,
              CASE WHEN request.status = 'Borrowed'
                THEN GREATEST(item.quantity - COALESCE(returned.accounted, 0), 0)
                ELSE item.quantity END::bigint AS quantity
         FROM public.borrow_request_items item
         CROSS JOIN LATERAL (
           SELECT request.id, request.status, request.borrow_date, request.return_date
             FROM public.borrow_requests request
            WHERE request.id = item.request_id
              AND ($2::bigint IS NULL OR request.id <> $2::bigint)
              AND request.status IN ('Pending', 'Validated', 'Approved', 'Borrowed')
              AND (request.status = 'Borrowed' OR request.borrow_date >= (now() AT TIME ZONE 'Asia/Manila')::date)
           OFFSET 0) request
         LEFT JOIN returned ON returned.request_id = item.request_id AND returned.inventory_id = item.inventory_id
        WHERE item.inventory_id = ANY($1::bigint[])
     ), demand_events AS (
       SELECT inventory_id, borrow_date AS date, quantity::numeric AS delta, true AS is_candidate
       FROM commitments WHERE status <> 'Borrowed' AND return_date >= borrow_date
       UNION ALL
       SELECT inventory_id, return_date + 1 AS date, -quantity::numeric AS delta, false AS is_candidate
       FROM commitments WHERE status <> 'Borrowed' AND return_date >= borrow_date
       UNION ALL
       SELECT inventory_id, borrow_date AS date, 0::numeric AS delta, true AS is_candidate
       FROM commitments WHERE status <> 'Borrowed'
     ), daily_changes AS (
       SELECT inventory_id, date, SUM(delta) AS delta, bool_or(is_candidate) AS is_candidate
       FROM demand_events GROUP BY inventory_id, date
     ), running_demand AS (
       SELECT inventory_id, is_candidate,
              SUM(delta) OVER (PARTITION BY inventory_id ORDER BY date ROWS UNBOUNDED PRECEDING) AS quantity
       FROM daily_changes
     ), totals AS (
       SELECT inventory_id,
              SUM(quantity) FILTER (WHERE status = 'Borrowed') AS borrowed,
              bool_or(quantity < 0 OR requested_quantity <= 0
                OR accounted < 0 OR accounted > requested_quantity) AS has_invalid_quantity
       FROM commitments GROUP BY inventory_id
     ), peaks AS (
       SELECT inventory_id, MAX(quantity) AS scheduled_peak FROM running_demand WHERE is_candidate GROUP BY inventory_id
     )
     SELECT wanted.inventory_id::text AS inventory_id,
       COALESCE(totals.borrowed, 0)::bigint AS borrowed,
       COALESCE(peaks.scheduled_peak, 0)::bigint AS scheduled_peak,
       COALESCE(totals.has_invalid_quantity, false) AS has_invalid_quantity
     FROM wanted
     LEFT JOIN totals ON totals.inventory_id = wanted.inventory_id
     LEFT JOIN peaks ON peaks.inventory_id = wanted.inventory_id
     ORDER BY wanted.inventory_id`;
function forSchema(strategy, schema) {
  if (!Object.hasOwn(queries,strategy)) throw new TypeError('Unknown peak-demand strategy');
  if (schema!=='pg_temp' && !/^lmo_sql_bench_[a-f0-9]{16}$/.test(schema)) throw new TypeError('Invalid research schema');
  return queries[strategy].replaceAll('public.', '"'+schema+'".');
}
module.exports = {queries, byInventory, forSchema};
