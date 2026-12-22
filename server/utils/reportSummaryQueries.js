"use strict";

// Report summary used by reportSummary in controllers/reportController.js
// (GET /api/reports/summary: admin Dashboard and Reports page). The six queries run in
// parallel; the page waits for the slowest. baseline: the original SQL, copied exactly from
// reportController.js before 2026-12-22. Kept for the benchmarks; do not edit it.
// optimized (2026-12-22): same rows and values, measured in server/benchmarks/appQueries.js.
// Queries without an optimized form are already proportional to what they return.
//  - summary: one pass over the receipts instead of three; timestamp ranges that can use
//    an index instead of converting every row to a Manila date; narrower range CTE.
//  - monthly: count per month first, then join the month list (no sort of every request).
//  - recent / upcoming: pick the 5 requests first, then read their items (no GROUP BY
//    over every request in the range).

const summaryBaseline = `WITH ranged_requests AS (
           SELECT * FROM borrow_requests
            WHERE borrow_date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR department_id=$3)
         ), ranged_items AS (
           SELECT items.*, requests.status, requests.student_id
             FROM borrow_request_items items
             JOIN ranged_requests requests ON requests.id = items.request_id
         ), ranged_return_items AS (
           SELECT return_items.*
             FROM borrowing_return_items return_items
             JOIN ranged_requests requests ON requests.id = return_items.request_id
         ), inventory_totals AS (
           SELECT COALESCE(SUM(GREATEST(0,
             COALESCE(quantity, 0) + COALESCE(additional_qty, 0) - COALESCE(replaces, 0)
             - COALESCE(missing, 0) - COALESCE(breakage, 0) - COALESCE(defective, 0)
             - COALESCE(total_loss, 0) - COALESCE(reserved_quantity, 0) - COALESCE(borrowed_quantity, 0)
           )), 0) AS available_units FROM inventory
           LEFT JOIN laboratory_rooms room ON room.id=inventory.room_id
           WHERE ($3::bigint IS NULL OR room.department_id=$3)
         )
         SELECT
           COUNT(*) AS total_borrowings,
           (SELECT COUNT(*) FROM public.borrow_requests WHERE status IN ('Pending', 'Validated') AND ($3::bigint IS NULL OR department_id=$3)) AS pending_requests,
           COUNT(*) FILTER (WHERE status = 'Approved') AS approved_requests,
           COUNT(*) FILTER (WHERE status = 'Borrowed') AS borrowed_requests,
           COUNT(*) FILTER (WHERE status = 'Returned') AS returned_requests,
           COUNT(*) FILTER (WHERE status = 'Rejected') AS rejected_requests,
           COUNT(DISTINCT lower(trim(student_id))) FILTER
             (WHERE status IN ('Pending', 'Validated', 'Approved', 'Borrowed')) AS active_borrowers,
           COALESCE((SELECT SUM(quantity) FROM ranged_items WHERE status = 'Borrowed'), 0) AS borrowed_units,
           COALESCE((SELECT SUM(good_quantity + damaged_quantity) FROM ranged_return_items), 0) AS returned_units,
           (SELECT available_units FROM inventory_totals) AS available_inventory_units,
           (SELECT COUNT(*) FROM asset_maintenance_records maintenance JOIN inventory maintained ON maintained.id=maintenance.inventory_id JOIN laboratory_rooms room ON room.id=maintained.room_id WHERE maintenance.status IN ('under_inspection','under_repair') AND ($3::bigint IS NULL OR room.department_id=$3)) AS open_maintenance_cases,
           (SELECT COUNT(*) FROM asset_maintenance_records maintenance JOIN inventory maintained ON maintained.id=maintenance.inventory_id JOIN laboratory_rooms room ON room.id=maintained.room_id WHERE maintenance.status IN ('under_inspection','under_repair') AND maintenance.due_date < (now() AT TIME ZONE 'Asia/Manila')::date AND ($3::bigint IS NULL OR room.department_id=$3)) AS overdue_maintenance_cases,
           (SELECT COALESCE(SUM(maintenance.cost),0) FROM asset_maintenance_records maintenance JOIN inventory maintained ON maintained.id=maintenance.inventory_id JOIN laboratory_rooms room ON room.id=maintained.room_id WHERE (maintenance.opened_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR room.department_id=$3)) AS maintenance_cost,
           (SELECT COUNT(*) FROM inventory_assets asset JOIN inventory stocked ON stocked.id=asset.inventory_id JOIN laboratory_rooms room ON room.id=stocked.room_id WHERE asset.inspection_interval_days IS NOT NULL AND asset.status<>'retired' AND ($3::bigint IS NULL OR room.department_id=$3)) AS scheduled_inspection_assets,
           (SELECT COUNT(*) FROM inventory_assets asset JOIN inventory stocked ON stocked.id=asset.inventory_id JOIN laboratory_rooms room ON room.id=stocked.room_id WHERE asset.status='available' AND asset.next_inspection_date IS NOT NULL AND asset.next_inspection_date <= (now() AT TIME ZONE 'Asia/Manila')::date AND ($3::bigint IS NULL OR room.department_id=$3)) AS overdue_inspection_assets,
           (SELECT COUNT(*) FROM transaction_receipts receipt JOIN borrow_requests request ON request.id=receipt.request_id WHERE (receipt.created_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR request.department_id=$3)) AS receipts_generated,
           (SELECT COUNT(*) FROM transaction_receipts receipt JOIN borrow_requests request ON request.id=receipt.request_id WHERE receipt.receipt_type = 'claim' AND (receipt.created_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR request.department_id=$3)) AS claim_receipts,
           (SELECT COUNT(*) FROM transaction_receipts receipt JOIN borrow_requests request ON request.id=receipt.request_id WHERE receipt.receipt_type = 'return' AND (receipt.created_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR request.department_id=$3)) AS return_receipts,
           COALESCE((
             SELECT SUM(good_quantity + damaged_quantity + missing_quantity)
               FROM borrowing_return_items returned_items
              JOIN borrow_requests returned_request ON returned_request.id=returned_items.request_id
              WHERE (returned_items.created_at AT TIME ZONE 'Asia/Manila')::date
                    = (now() AT TIME ZONE 'Asia/Manila')::date
                AND ($3::bigint IS NULL OR returned_request.department_id=$3)
           ), 0) AS returned_today
         FROM ranged_requests`;

const statusesBaseline = `SELECT status, COUNT(*) AS value
           FROM borrow_requests
          WHERE borrow_date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR department_id=$3)
          GROUP BY status ORDER BY status`;

const monthlyBaseline = `WITH months AS (
           SELECT generate_series(
             date_trunc('month', $1::date), date_trunc('month', $2::date), interval '1 month'
           )::date AS month
         )
         SELECT to_char(months.month, 'YYYY-MM') AS month,
                COUNT(requests.id) AS borrowings,
                COUNT(requests.id) FILTER (WHERE requests.status = 'Approved') AS approved,
                COUNT(requests.id) FILTER (WHERE requests.status = 'Returned') AS returned
           FROM months
           LEFT JOIN borrow_requests requests
             ON date_trunc('month', requests.borrow_date) = months.month
            AND requests.borrow_date BETWEEN $1::date AND $2::date
            AND ($3::bigint IS NULL OR requests.department_id=$3)
          GROUP BY months.month ORDER BY months.month`;

const mostBorrowedBaseline = `SELECT inventory.id, inventory.item_name,
                COALESCE(SUM(items.quantity), 0) AS borrowed
           FROM borrow_request_items items
           JOIN borrow_requests requests ON requests.id = items.request_id
           JOIN inventory ON inventory.id = items.inventory_id
          WHERE requests.borrow_date BETWEEN $1::date AND $2::date
            AND ($3::bigint IS NULL OR requests.department_id=$3)
            AND requests.status IN ('Borrowed', 'Returned')
          GROUP BY inventory.id, inventory.item_name
          ORDER BY borrowed DESC, inventory.item_name
          LIMIT 10`;

const recentBaseline = `SELECT requests.id, requests.student_name, requests.borrow_date,
                requests.status,
                COALESCE(string_agg(inventory.item_name, ', ' ORDER BY inventory.item_name), 'No items') AS items
           FROM borrow_requests requests
           LEFT JOIN borrow_request_items request_items ON request_items.request_id = requests.id
           LEFT JOIN inventory ON inventory.id = request_items.inventory_id
          WHERE requests.borrow_date BETWEEN $1::date AND $2::date
            AND ($3::bigint IS NULL OR requests.department_id=$3)
          GROUP BY requests.id
          ORDER BY requests.created_at DESC, requests.id DESC
          LIMIT 5`;

const upcomingBaseline = `SELECT requests.id, requests.borrow_date, requests.purpose,
                COALESCE(SUM(items.quantity), 0) AS units
          FROM borrow_requests requests
          LEFT JOIN borrow_request_items items ON items.request_id = requests.id
          WHERE requests.borrow_date >= (now() AT TIME ZONE 'Asia/Manila')::date
            AND ($1::bigint IS NULL OR requests.department_id = $1)
            AND requests.status IN ('Approved', 'Borrowed')
        GROUP BY requests.id
        ORDER BY requests.borrow_date, requests.id
        LIMIT 5`;

const summaryOptimized = `WITH ranged_requests AS (
           SELECT id, status, student_id FROM borrow_requests
            WHERE borrow_date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR department_id=$3)
         ), ranged_items AS (
           SELECT items.*, requests.status, requests.student_id
             FROM borrow_request_items items
             JOIN ranged_requests requests ON requests.id = items.request_id
         ), ranged_return_items AS (
           SELECT return_items.*
             FROM borrowing_return_items return_items
             JOIN ranged_requests requests ON requests.id = return_items.request_id
         ), inventory_totals AS (
           SELECT COALESCE(SUM(GREATEST(0,
             COALESCE(quantity, 0) + COALESCE(additional_qty, 0) - COALESCE(replaces, 0)
             - COALESCE(missing, 0) - COALESCE(breakage, 0) - COALESCE(defective, 0)
             - COALESCE(total_loss, 0) - COALESCE(reserved_quantity, 0) - COALESCE(borrowed_quantity, 0)
           )), 0) AS available_units FROM inventory
           LEFT JOIN laboratory_rooms room ON room.id=inventory.room_id
           WHERE ($3::bigint IS NULL OR room.department_id=$3)
         ), receipt_counts AS (
           -- One pass over the receipts in the date range. receipt.request_id is NOT NULL and
           -- references borrow_requests, so the department test is only needed when $3 is set.
           SELECT COUNT(*) AS receipts_generated,
                  COUNT(*) FILTER (WHERE receipt.receipt_type = 'claim') AS claim_receipts,
                  COUNT(*) FILTER (WHERE receipt.receipt_type = 'return') AS return_receipts
             FROM transaction_receipts receipt
            WHERE receipt.created_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Manila'
              AND receipt.created_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Manila'
              AND ($3::bigint IS NULL OR EXISTS (
                    SELECT 1 FROM borrow_requests request
                     WHERE request.id = receipt.request_id AND request.department_id = $3))
         )
         SELECT
           COUNT(*) AS total_borrowings,
           (SELECT COUNT(*) FROM public.borrow_requests WHERE status IN ('Pending', 'Validated') AND ($3::bigint IS NULL OR department_id=$3)) AS pending_requests,
           COUNT(*) FILTER (WHERE status = 'Approved') AS approved_requests,
           COUNT(*) FILTER (WHERE status = 'Borrowed') AS borrowed_requests,
           COUNT(*) FILTER (WHERE status = 'Returned') AS returned_requests,
           COUNT(*) FILTER (WHERE status = 'Rejected') AS rejected_requests,
           COUNT(DISTINCT lower(trim(student_id))) FILTER
             (WHERE status IN ('Pending', 'Validated', 'Approved', 'Borrowed')) AS active_borrowers,
           COALESCE((SELECT SUM(quantity) FROM ranged_items WHERE status = 'Borrowed'), 0) AS borrowed_units,
           COALESCE((SELECT SUM(good_quantity + damaged_quantity) FROM ranged_return_items), 0) AS returned_units,
           (SELECT available_units FROM inventory_totals) AS available_inventory_units,
           (SELECT COUNT(*) FROM asset_maintenance_records maintenance JOIN inventory maintained ON maintained.id=maintenance.inventory_id JOIN laboratory_rooms room ON room.id=maintained.room_id WHERE maintenance.status IN ('under_inspection','under_repair') AND ($3::bigint IS NULL OR room.department_id=$3)) AS open_maintenance_cases,
           (SELECT COUNT(*) FROM asset_maintenance_records maintenance JOIN inventory maintained ON maintained.id=maintenance.inventory_id JOIN laboratory_rooms room ON room.id=maintained.room_id WHERE maintenance.status IN ('under_inspection','under_repair') AND maintenance.due_date < (now() AT TIME ZONE 'Asia/Manila')::date AND ($3::bigint IS NULL OR room.department_id=$3)) AS overdue_maintenance_cases,
           (SELECT COALESCE(SUM(maintenance.cost),0) FROM asset_maintenance_records maintenance JOIN inventory maintained ON maintained.id=maintenance.inventory_id JOIN laboratory_rooms room ON room.id=maintained.room_id WHERE maintenance.opened_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Manila' AND maintenance.opened_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Manila' AND ($3::bigint IS NULL OR room.department_id=$3)) AS maintenance_cost,
           (SELECT COUNT(*) FROM inventory_assets asset JOIN inventory stocked ON stocked.id=asset.inventory_id JOIN laboratory_rooms room ON room.id=stocked.room_id WHERE asset.inspection_interval_days IS NOT NULL AND asset.status<>'retired' AND ($3::bigint IS NULL OR room.department_id=$3)) AS scheduled_inspection_assets,
           (SELECT COUNT(*) FROM inventory_assets asset JOIN inventory stocked ON stocked.id=asset.inventory_id JOIN laboratory_rooms room ON room.id=stocked.room_id WHERE asset.status='available' AND asset.next_inspection_date IS NOT NULL AND asset.next_inspection_date <= (now() AT TIME ZONE 'Asia/Manila')::date AND ($3::bigint IS NULL OR room.department_id=$3)) AS overdue_inspection_assets,
           (SELECT receipts_generated FROM receipt_counts) AS receipts_generated,
           (SELECT claim_receipts FROM receipt_counts) AS claim_receipts,
           (SELECT return_receipts FROM receipt_counts) AS return_receipts,
           COALESCE((
             SELECT SUM(good_quantity + damaged_quantity + missing_quantity)
               FROM borrowing_return_items returned_items
              JOIN borrow_requests returned_request ON returned_request.id=returned_items.request_id
              WHERE returned_items.created_at >= ((now() AT TIME ZONE 'Asia/Manila')::date)::timestamp AT TIME ZONE 'Asia/Manila'
                AND returned_items.created_at < ((now() AT TIME ZONE 'Asia/Manila')::date + 1)::timestamp AT TIME ZONE 'Asia/Manila'
                AND ($3::bigint IS NULL OR returned_request.department_id=$3)
           ), 0) AS returned_today
         FROM ranged_requests`;

const monthlyOptimized = `WITH months AS (
           SELECT generate_series(
             date_trunc('month', $1::date), date_trunc('month', $2::date), interval '1 month'
           )::date AS month
         ), counted AS (
           SELECT date_trunc('month', requests.borrow_date)::date AS month,
                  COUNT(*) AS borrowings,
                  COUNT(*) FILTER (WHERE requests.status = 'Approved') AS approved,
                  COUNT(*) FILTER (WHERE requests.status = 'Returned') AS returned
             FROM borrow_requests requests
            WHERE requests.borrow_date BETWEEN $1::date AND $2::date
              AND ($3::bigint IS NULL OR requests.department_id=$3)
            GROUP BY 1
         )
         SELECT to_char(months.month, 'YYYY-MM') AS month,
                COALESCE(counted.borrowings, 0) AS borrowings,
                COALESCE(counted.approved, 0) AS approved,
                COALESCE(counted.returned, 0) AS returned
           FROM months
           LEFT JOIN counted ON counted.month = months.month
          ORDER BY months.month`;

const recentOptimized = `SELECT requests.id, requests.student_name, requests.borrow_date,
                requests.status,
                COALESCE((
                  SELECT string_agg(inventory.item_name, ', ' ORDER BY inventory.item_name)
                    FROM borrow_request_items request_items
                    JOIN inventory ON inventory.id = request_items.inventory_id
                   WHERE request_items.request_id = requests.id
                ), 'No items') AS items
           FROM borrow_requests requests
          WHERE requests.borrow_date BETWEEN $1::date AND $2::date
            AND ($3::bigint IS NULL OR requests.department_id=$3)
          ORDER BY requests.created_at DESC, requests.id DESC
          LIMIT 5`;

const upcomingOptimized = `SELECT requests.id, requests.borrow_date, requests.purpose,
                COALESCE((
                  SELECT SUM(items.quantity) FROM borrow_request_items items
                   WHERE items.request_id = requests.id
                ), 0) AS units
          FROM borrow_requests requests
          WHERE requests.borrow_date >= (now() AT TIME ZONE 'Asia/Manila')::date
            AND ($1::bigint IS NULL OR requests.department_id = $1)
            AND requests.status IN ('Approved', 'Borrowed')
        ORDER BY requests.borrow_date, requests.id
        LIMIT 5`;

const queries = Object.freeze({
  summary: Object.freeze({ baseline: summaryBaseline, optimized: summaryOptimized }),
  statuses: Object.freeze({ baseline: statusesBaseline }),
  monthly: Object.freeze({ baseline: monthlyBaseline, optimized: monthlyOptimized }),
  mostBorrowed: Object.freeze({ baseline: mostBorrowedBaseline }),
  recent: Object.freeze({ baseline: recentBaseline, optimized: recentOptimized }),
  upcoming: Object.freeze({ baseline: upcomingBaseline, optimized: upcomingOptimized }),
});
// The version the app runs: optimized where one exists, else the original.
const appQuery = (name) => queries[name].optimized ?? queries[name].baseline;
module.exports = { queries, appQuery };
