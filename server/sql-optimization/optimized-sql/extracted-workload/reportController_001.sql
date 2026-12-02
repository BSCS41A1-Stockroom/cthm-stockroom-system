WITH ranged_requests AS (
           SELECT *
             FROM borrow_requests
            WHERE borrow_date BETWEEN $1::date AND $2::date
              AND ($3::bigint IS NULL OR department_id = $3)
         ),
         ranged_items AS (
           SELECT items.*, requests.status, requests.student_id
             FROM borrow_request_items items
             JOIN ranged_requests requests
               ON requests.id = items.request_id
         ),
         ranged_return_items AS (
           SELECT return_items.*
             FROM borrowing_return_items return_items
             JOIN ranged_requests requests
               ON requests.id = return_items.request_id
         ),
         inventory_totals AS (
           SELECT COALESCE(
             SUM(
               GREATEST(
                 0,
                 COALESCE(quantity, 0)
                 + COALESCE(additional_qty, 0)
                 - COALESCE(replaces, 0)
                 - COALESCE(missing, 0)
                 - COALESCE(breakage, 0)
                 - COALESCE(defective, 0)
                 - COALESCE(total_loss, 0)
                 - COALESCE(reserved_quantity, 0)
                 - COALESCE(borrowed_quantity, 0)
               )
             ),
             0
           ) AS available_units
           FROM inventory
           LEFT JOIN laboratory_rooms room
             ON room.id = inventory.room_id
           WHERE ($3::bigint IS NULL OR room.department_id = $3)
         ),
         maintenance_totals AS (
           SELECT
             COUNT(*) FILTER (
               WHERE maintenance.status IN ('under_inspection', 'under_repair')
             ) AS open_maintenance_cases,
             COUNT(*) FILTER (
               WHERE maintenance.status IN ('under_inspection', 'under_repair')
                 AND maintenance.due_date <
                     (now() AT TIME ZONE 'Asia/Manila')::date
             ) AS overdue_maintenance_cases,
             COALESCE(
               SUM(maintenance.cost) FILTER (
                 WHERE (maintenance.opened_at AT TIME ZONE 'Asia/Manila')::date
                       BETWEEN $1::date AND $2::date
               ),
               0
             ) AS maintenance_cost
           FROM asset_maintenance_records maintenance
           JOIN inventory maintained
             ON maintained.id = maintenance.inventory_id
           JOIN laboratory_rooms room
             ON room.id = maintained.room_id
           WHERE ($3::bigint IS NULL OR room.department_id = $3)
         ),
         inspection_totals AS (
           SELECT
             COUNT(*) FILTER (
               WHERE asset.inspection_interval_days IS NOT NULL
                 AND asset.status <> 'retired'
             ) AS scheduled_inspection_assets,
             COUNT(*) FILTER (
               WHERE asset.status = 'available'
                 AND asset.next_inspection_date IS NOT NULL
                 AND asset.next_inspection_date <=
                     (now() AT TIME ZONE 'Asia/Manila')::date
             ) AS overdue_inspection_assets
           FROM inventory_assets asset
           JOIN inventory stocked
             ON stocked.id = asset.inventory_id
           JOIN laboratory_rooms room
             ON room.id = stocked.room_id
           WHERE ($3::bigint IS NULL OR room.department_id = $3)
         ),
         receipt_totals AS (
           SELECT
             COUNT(*) AS receipts_generated,
             COUNT(*) FILTER (
               WHERE receipt.receipt_type = 'claim'
             ) AS claim_receipts,
             COUNT(*) FILTER (
               WHERE receipt.receipt_type = 'return'
             ) AS return_receipts
           FROM transaction_receipts receipt
           JOIN borrow_requests request
             ON request.id = receipt.request_id
           WHERE (receipt.created_at AT TIME ZONE 'Asia/Manila')::date
                 BETWEEN $1::date AND $2::date
             AND ($3::bigint IS NULL OR request.department_id = $3)
         ),
         request_totals AS (
           SELECT
             COUNT(*) AS total_borrowings,
             (
               SELECT COUNT(*)
                 FROM public.borrow_requests
                WHERE status IN ('Pending', 'Validated')
                  AND ($3::bigint IS NULL OR department_id = $3)
             ) AS pending_requests,
             COUNT(*) FILTER (
               WHERE status = 'Approved'
             ) AS approved_requests,
             COUNT(*) FILTER (
               WHERE status = 'Borrowed'
             ) AS borrowed_requests,
             COUNT(*) FILTER (
               WHERE status = 'Returned'
             ) AS returned_requests,
             COUNT(*) FILTER (
               WHERE status = 'Rejected'
             ) AS rejected_requests,
             COUNT(DISTINCT lower(trim(student_id))) FILTER (
               WHERE status IN (
                 'Pending',
                 'Validated',
                 'Approved',
                 'Borrowed'
               )
             ) AS active_borrowers,
             COALESCE(
               (
                 SELECT SUM(quantity)
                   FROM ranged_items
                  WHERE status = 'Borrowed'
               ),
               0
             ) AS borrowed_units,
             COALESCE(
               (
                 SELECT SUM(good_quantity + damaged_quantity)
                   FROM ranged_return_items
               ),
               0
             ) AS returned_units
           FROM ranged_requests
         )
         SELECT
           request_totals.total_borrowings,
           request_totals.pending_requests,
           request_totals.approved_requests,
           request_totals.borrowed_requests,
           request_totals.returned_requests,
           request_totals.rejected_requests,
           request_totals.active_borrowers,
           request_totals.borrowed_units,
           request_totals.returned_units,
           inventory_totals.available_units AS available_inventory_units,
           maintenance_totals.open_maintenance_cases,
           maintenance_totals.overdue_maintenance_cases,
           maintenance_totals.maintenance_cost,
           inspection_totals.scheduled_inspection_assets,
           inspection_totals.overdue_inspection_assets,
           receipt_totals.receipts_generated,
           receipt_totals.claim_receipts,
           receipt_totals.return_receipts,

           COALESCE(
             (
               SELECT SUM(
                 good_quantity
                 + damaged_quantity
                 + missing_quantity
               )
                 FROM borrowing_return_items returned_items
                 JOIN borrow_requests returned_request
                   ON returned_request.id = returned_items.request_id
                WHERE (
                  returned_items.created_at AT TIME ZONE 'Asia/Manila'
                )::date = (now() AT TIME ZONE 'Asia/Manila')::date
                  AND (
                    $3::bigint IS NULL
                    OR returned_request.department_id = $3
                  )
             ),
             0
           ) AS returned_today

         FROM request_totals
         CROSS JOIN inventory_totals
         CROSS JOIN maintenance_totals
         CROSS JOIN inspection_totals
         CROSS JOIN receipt_totals