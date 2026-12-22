"use strict";

// Frozen original query: do not optimize this template in place. Compare with
// research/sql-baseline/2026-10-23/04-inventory-commitments.sql.
const baseline = `WITH returned AS (
       SELECT request_id, inventory_id,
              SUM(good_quantity + damaged_quantity + missing_quantity)::bigint AS accounted
         FROM borrowing_return_items
        GROUP BY request_id, inventory_id
     )
     SELECT bri.inventory_id,
            COALESCE(SUM(CASE
              WHEN br.status = 'Borrowed' THEN GREATEST(bri.quantity - COALESCE(returned.accounted, 0), 0)
              ELSE bri.quantity
            END), 0)::bigint AS quantity,
            count(*) FILTER (WHERE bri.quantity IS NULL OR bri.quantity <= 0
              OR COALESCE(returned.accounted, 0) < 0
              OR COALESCE(returned.accounted, 0) > bri.quantity) > 0 AS has_invalid_quantity
       FROM borrow_request_items bri
       JOIN borrow_requests br ON br.id = bri.request_id
       LEFT JOIN returned ON returned.request_id = bri.request_id AND returned.inventory_id = bri.inventory_id
      WHERE bri.inventory_id::text = ANY($1::text[])
        AND (br.status = 'Borrowed' OR (
          br.status = ANY($2::text[])
          AND (br.borrow_date + COALESCE(br.start_time,time '00:00'))
            < CASE WHEN $6::time IS NULL THEN ($3::date + 1)::timestamp ELSE $3::date + $6::time END
          AND (CASE WHEN br.end_time IS NULL THEN (br.return_date + 1)::timestamp ELSE br.return_date + br.end_time END)
            > ($4::date + COALESCE($5::time,time '00:00'))
        ))
      GROUP BY bri.inventory_id`;

// Controlled transformations of fixed SQL, never user-provided SQL. Keep the
// original predicate, casts, arithmetic and invalid-data detection identical.
const projection = baseline.slice(baseline.indexOf('     SELECT bri.inventory_id,'), baseline.indexOf('       FROM borrow_request_items bri'));
const predicate = baseline.slice(baseline.indexOf('      WHERE bri.inventory_id'), baseline.indexOf('      GROUP BY bri.inventory_id'));
const candidates = `SELECT bri.request_id, bri.inventory_id, bri.quantity, br.status
 FROM borrow_request_items bri
 JOIN borrow_requests br ON br.id = bri.request_id
 ${predicate}`;
const candidateRestricted = `WITH candidates AS (${candidates}), returned AS (
 SELECT ret.request_id, ret.inventory_id,
        SUM(ret.good_quantity + ret.damaged_quantity + ret.missing_quantity)::bigint AS accounted
 FROM borrowing_return_items ret
 WHERE EXISTS (SELECT 1 FROM candidates c
               WHERE c.request_id = ret.request_id AND c.inventory_id = ret.inventory_id)
 GROUP BY ret.request_id, ret.inventory_id
)
${projection.replaceAll('br.status', 'bri.status')}
FROM candidates bri
LEFT JOIN returned ON returned.request_id = bri.request_id AND returned.inventory_id = bri.inventory_id
GROUP BY bri.inventory_id`;
const perCandidate = `${projection}
FROM borrow_request_items bri
JOIN borrow_requests br ON br.id = bri.request_id
LEFT JOIN LATERAL (
 SELECT SUM(ret.good_quantity + ret.damaged_quantity + ret.missing_quantity)::bigint AS accounted
 FROM borrowing_return_items ret
 WHERE ret.request_id = bri.request_id AND ret.inventory_id = bri.inventory_id
) returned ON true
${predicate}
GROUP BY bri.inventory_id`;

// perCandidateIndexed (2026-12-22): perCandidate with an index-usable item filter.
// "bri.inventory_id::text = ANY($1::text[])" casts every row's column, so PostgreSQL
// cannot use the (inventory_id, request_id) index and reads the whole item table.
// The replacement casts the requested ids once instead of every row. With node-pg's
// unnamed statements PostgreSQL plans each call with the actual ids, folds the cast to a
// constant bigint array and uses per-value statistics (a hot item still gets a scan).
// "::bigint[]" fails on text such as "abc", so callers must pass ids through
// canonicalInventoryIds (commitmentParameters does). That never changes a result: text
// equals bigint::text only for the canonical decimal form of a bigint (optional "-", no
// leading zeros or spaces, in range), so the values it drops could never match.
const castFilter = 'bri.inventory_id::text = ANY($1::text[])';
const indexedFilter = 'bri.inventory_id = ANY($1::text[]::bigint[])';
if (perCandidate.split(castFilter).length !== 2) throw new Error('commitmentQueries: item filter not found exactly once');
const perCandidateIndexed = perCandidate.replace(castFilter, () => indexedFilter);

const queries = Object.freeze({ baseline, candidateRestricted, perCandidate, perCandidateIndexed });
function queryFor(strategy = 'baseline') {
  if (!Object.hasOwn(queries, strategy)) throw new TypeError('Unknown commitment query strategy');
  return queries[strategy];
}
const CANONICAL_BIGINT = /^(0|-?[1-9][0-9]{0,18})$/;
const BIGINT_MIN = -(2n ** 63n), BIGINT_MAX = 2n ** 63n - 1n;
function canonicalInventoryIds(inventoryIds) {
  return inventoryIds.filter((id) => typeof id === 'string' && CANONICAL_BIGINT.test(id)
    && BigInt(id) >= BIGINT_MIN && BigInt(id) <= BIGINT_MAX);
}
function commitmentParameters(inventoryIds, request) {
  return [canonicalInventoryIds(inventoryIds), ['Pending', 'Validated', 'Approved'], request.returnDate,
    request.borrowDate, request.startTime, request.endTime];
}
module.exports = { queries, queryFor, commitmentParameters, canonicalInventoryIds };
