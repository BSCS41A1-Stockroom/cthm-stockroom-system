"use strict";

// QR return lookup used by findBorrowedRequests in controllers/qrController.js.
// baseline: the original SQL, copied exactly from qrController.js (lines 54-80 before
// 2026-12-08). Kept so the benchmarks still compare against the original; do not edit it.
// filtered: the optimized version the app now runs. It is generated from the original by
// replacing only the return-history subquery, so the rest of the statement stays identical.
const baseline = `SELECT request.id, request.borrow_date, request.return_date, request.purpose,
            json_agg(json_build_object(
              'inventoryId', item.inventory_id, 'name', inventory.item_name,
              'quantity', item.quantity, 'trackingType', inventory.tracking_type,
              'accountedQuantity', COALESCE(returned.accounted, 0),
              'outstandingQuantity', GREATEST(item.quantity-COALESCE(returned.accounted, 0), 0)
              ,'assets', (SELECT COALESCE(json_agg(json_build_object(
                'id', asset.id, 'assetNumber', asset.asset_number, 'serialNumber', asset.serial_number
              ) ORDER BY asset.asset_number), '[]'::json)
                FROM public.borrowing_asset_assignments assignment
                JOIN public.inventory_assets asset ON asset.id=assignment.asset_id
                WHERE assignment.request_id=request.id AND assignment.inventory_id=item.inventory_id
                  AND assignment.returned_at IS NULL)
            ) ORDER BY item.inventory_id) AS items
       FROM public.borrow_requests request
       JOIN public.borrow_request_items item ON item.request_id=request.id
       JOIN public.inventory inventory ON inventory.id=item.inventory_id
       LEFT JOIN (
         SELECT request_id, inventory_id,
                SUM(good_quantity+damaged_quantity+missing_quantity)::integer AS accounted
           FROM public.borrowing_return_items GROUP BY request_id, inventory_id
      ) returned ON returned.request_id=request.id AND returned.inventory_id=item.inventory_id
      WHERE request.user_id=$1 AND request.status='Borrowed'
        AND ($2::bigint IS NULL OR request.department_id=$2)
      GROUP BY request.id
     HAVING bool_or(item.quantity > COALESCE(returned.accounted, 0))
      ORDER BY request.return_date, request.id LIMIT 20`;

const allReturnHistory = /LEFT JOIN \(\s*SELECT request_id, inventory_id,\s*(SUM\(good_quantity\+damaged_quantity\+missing_quantity\)::integer AS accounted)\s*FROM public\.borrowing_return_items GROUP BY request_id, inventory_id\s*\) returned ON returned\.request_id=request\.id AND returned\.inventory_id=item\.inventory_id/;
if (!allReturnHistory.test(baseline)) throw new Error("qrReturnQueries: original return-history subquery not found");

// Look up returns only for this request item, through the (request_id, inventory_id) index.
// "$1" in the replacement re-inserts the captured SUM(...) AS accounted expression.
const filtered = baseline.replace(allReturnHistory,
  "LEFT JOIN LATERAL (\n         SELECT $1\n           FROM public.borrowing_return_items history\n          WHERE history.request_id=request.id AND history.inventory_id=item.inventory_id\n       ) returned ON true");

const queries = Object.freeze({ baseline, filtered });
module.exports = { queries };
