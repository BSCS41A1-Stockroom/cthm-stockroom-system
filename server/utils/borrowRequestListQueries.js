"use strict";

// Borrowing-request list used by listBorrowRequests in controllers/borrowController.js
// (GET /api/borrowings: admin Requests page, staff/professor pages, student My Requests).
// baseline: the original SQL, copied exactly from borrowController.js (lines 896-966 before
// 2026-12-22). Kept so the benchmarks still compare against the original; do not edit it.
const baseline = `SELECT br.id, br.replaces_request_id, br.student_name, br.student_id, br.borrow_date,
              br.return_date, br.start_time, br.end_time, br.actual_returned_at, br.purpose, br.status, br.created_at,
              br.cancelled_by,br.cancelled_at,br.cancellation_reason,br.cancellation_type,
              canceller.full_name AS cancelled_by_name,
              br.department_id,department.name AS department_name,department.code AS department_code,
              br.section_id,section.name AS section_name,br.assigned_professor_user_id,
              professor.full_name AS assigned_professor_name,
              (SELECT status FROM public.borrow_request_authorizations WHERE request_id=br.id) AS authorization_status,
              (SELECT review_token FROM public.borrow_request_authorizations WHERE request_id=br.id) AS authorization_token,
              (SELECT professor_name FROM public.borrow_request_authorizations WHERE request_id=br.id) AS professor_name,
              (SELECT authorized_at FROM public.borrow_request_authorizations WHERE request_id=br.id) AS authorized_at,
              (SELECT verified_name FROM public.borrow_request_custodian_authorizations WHERE request_id=br.id) AS custodian_verified_name,
              (SELECT verified_at FROM public.borrow_request_custodian_authorizations WHERE request_id=br.id) AS custodian_verified_at,
              (SELECT approved_name FROM public.borrow_request_custodian_authorizations WHERE request_id=br.id) AS custodian_approved_name,
              (SELECT approved_at FROM public.borrow_request_custodian_authorizations WHERE request_id=br.id) AS custodian_approved_at,
              (SELECT staff_name FROM public.borrowing_transaction_signatures WHERE request_id=br.id AND transaction_type='release' LIMIT 1) AS released_name,
              (SELECT signed_at FROM public.borrowing_transaction_signatures WHERE request_id=br.id AND transaction_type='release' LIMIT 1) AS released_at,
              (SELECT staff_name FROM public.borrowing_transaction_signatures WHERE request_id=br.id AND transaction_type='return' ORDER BY signed_at DESC,id DESC LIMIT 1) AS returned_name,
              (SELECT signed_at FROM public.borrowing_transaction_signatures WHERE request_id=br.id AND transaction_type='return' ORDER BY signed_at DESC,id DESC LIMIT 1) AS returned_at,
              (br.status = 'Borrowed' AND br.return_date < (now() AT TIME ZONE 'Asia/Manila')::date) AS overdue,
              (SELECT closure.title FROM public.calendar_closures closure
                WHERE closure.is_active=true
                  AND (closure.department_id IS NULL OR closure.department_id=br.department_id)
                  AND (closure.start_date + COALESCE(closure.start_time,time '00:00'))
                    < (CASE WHEN br.end_time IS NULL THEN (br.return_date + 1)::timestamp ELSE br.return_date + br.end_time END)
                  AND (br.borrow_date + COALESCE(br.start_time,time '00:00'))
                    < (CASE WHEN closure.end_time IS NULL THEN (closure.end_date + 1)::timestamp ELSE closure.end_date + closure.end_time END)
                ORDER BY closure.start_date, closure.id LIMIT 1) AS calendar_disruption,
              COALESCE(
                json_agg(json_build_object(
                  'name', inventory.item_name,
                  'inventoryId', bri.inventory_id,
                  'quantity', bri.quantity,
                  'trackingType', inventory.tracking_type,
                  'assets', (SELECT COALESCE(json_agg(json_build_object(
                    'assetNumber', asset.asset_number, 'serialNumber', asset.serial_number,
                    'status', asset.status, 'condition', asset.condition,
                    'returnedAt', assignment.returned_at, 'returnCondition', assignment.return_condition
                  ) ORDER BY asset.asset_number), '[]'::json)
                    FROM borrowing_asset_assignments assignment
                    JOIN inventory_assets asset ON asset.id=assignment.asset_id
                    WHERE assignment.request_id=br.id AND assignment.inventory_id=bri.inventory_id),
                  'goodQuantity', COALESCE(returned.good_quantity, 0),
                  'damagedQuantity', COALESCE(returned.damaged_quantity, 0),
                  'missingQuantity', COALESCE(returned.missing_quantity, 0),
                  'accountedQuantity', COALESCE(returned.accounted_quantity, 0),
                  'outstandingQuantity', GREATEST(0, bri.quantity - COALESCE(returned.accounted_quantity, 0))
                ) ORDER BY bri.inventory_id) FILTER (WHERE bri.inventory_id IS NOT NULL),
                '[]'::json
              ) AS items
         FROM borrow_requests br
         LEFT JOIN borrow_request_items bri ON bri.request_id = br.id
         LEFT JOIN inventory ON inventory.id = bri.inventory_id
         LEFT JOIN public.academic_departments department ON department.id=br.department_id
         LEFT JOIN public.academic_sections section ON section.id=br.section_id
         LEFT JOIN public.profiles professor ON professor.user_id=br.assigned_professor_user_id
         LEFT JOIN public.profiles canceller ON canceller.user_id=br.cancelled_by
         LEFT JOIN (
           SELECT request_id, inventory_id,
                  SUM(good_quantity)::integer AS good_quantity,
                  SUM(damaged_quantity)::integer AS damaged_quantity,
                  SUM(missing_quantity)::integer AS missing_quantity,
                  SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted_quantity
             FROM borrowing_return_items GROUP BY request_id, inventory_id
         ) returned ON returned.request_id = br.id AND returned.inventory_id = bri.inventory_id
        WHERE ($1::boolean = false OR br.user_id = $2::uuid)
          AND ($3::boolean = false OR br.assigned_professor_user_id = $2::uuid)
          AND ($4::boolean = false OR br.department_id = $5::bigint)
        GROUP BY br.id,department.id,section.id,professor.user_id,canceller.user_id
        ORDER BY br.created_at DESC, br.id DESC`;

// optimized: the version the app runs since 2026-12-22. Same columns, rows and order.
// 1. Return totals are looked up per request item through the (request_id, inventory_id)
//    index (LEFT JOIN LATERAL) instead of summing the whole borrowing_return_items table.
// 2. Each request's items are aggregated in a per-request LATERAL subquery, so the outer
//    query no longer joins every item row and then GROUPs BY the request again.
// 3. The 8 one-row authorization lookups become 2 joins on their unique request_id keys,
//    and the 4 signature lookups become 2 LATERAL lookups that read one row each.
//    The release signature is unique per request (partial unique index), so one LIMIT 1
//    row supplies both columns, exactly as the two original subqueries did.
// The calendar-closure subquery, overdue flag, WHERE clause and ORDER BY are unchanged.
const optimized = `SELECT br.id, br.replaces_request_id, br.student_name, br.student_id, br.borrow_date,
              br.return_date, br.start_time, br.end_time, br.actual_returned_at, br.purpose, br.status, br.created_at,
              br.cancelled_by,br.cancelled_at,br.cancellation_reason,br.cancellation_type,
              canceller.full_name AS cancelled_by_name,
              br.department_id,department.name AS department_name,department.code AS department_code,
              br.section_id,section.name AS section_name,br.assigned_professor_user_id,
              professor.full_name AS assigned_professor_name,
              professor_review.status AS authorization_status,
              professor_review.review_token AS authorization_token,
              professor_review.professor_name AS professor_name,
              professor_review.authorized_at AS authorized_at,
              custodian.verified_name AS custodian_verified_name,
              custodian.verified_at AS custodian_verified_at,
              custodian.approved_name AS custodian_approved_name,
              custodian.approved_at AS custodian_approved_at,
              released.staff_name AS released_name,
              released.signed_at AS released_at,
              returned_signature.staff_name AS returned_name,
              returned_signature.signed_at AS returned_at,
              (br.status = 'Borrowed' AND br.return_date < (now() AT TIME ZONE 'Asia/Manila')::date) AS overdue,
              (SELECT closure.title FROM public.calendar_closures closure
                WHERE closure.is_active=true
                  AND (closure.department_id IS NULL OR closure.department_id=br.department_id)
                  AND (closure.start_date + COALESCE(closure.start_time,time '00:00'))
                    < (CASE WHEN br.end_time IS NULL THEN (br.return_date + 1)::timestamp ELSE br.return_date + br.end_time END)
                  AND (br.borrow_date + COALESCE(br.start_time,time '00:00'))
                    < (CASE WHEN closure.end_time IS NULL THEN (closure.end_date + 1)::timestamp ELSE closure.end_date + closure.end_time END)
                ORDER BY closure.start_date, closure.id LIMIT 1) AS calendar_disruption,
              request_items.items
         FROM borrow_requests br
         LEFT JOIN public.academic_departments department ON department.id=br.department_id
         LEFT JOIN public.academic_sections section ON section.id=br.section_id
         LEFT JOIN public.profiles professor ON professor.user_id=br.assigned_professor_user_id
         LEFT JOIN public.profiles canceller ON canceller.user_id=br.cancelled_by
         LEFT JOIN public.borrow_request_authorizations professor_review ON professor_review.request_id=br.id
         LEFT JOIN public.borrow_request_custodian_authorizations custodian ON custodian.request_id=br.id
         LEFT JOIN LATERAL (
           SELECT staff_name, signed_at FROM public.borrowing_transaction_signatures
            WHERE request_id=br.id AND transaction_type='release' LIMIT 1
         ) released ON true
         LEFT JOIN LATERAL (
           SELECT staff_name, signed_at FROM public.borrowing_transaction_signatures
            WHERE request_id=br.id AND transaction_type='return' ORDER BY signed_at DESC,id DESC LIMIT 1
         ) returned_signature ON true
         CROSS JOIN LATERAL (
           SELECT COALESCE(
                json_agg(json_build_object(
                  'name', inventory.item_name,
                  'inventoryId', bri.inventory_id,
                  'quantity', bri.quantity,
                  'trackingType', inventory.tracking_type,
                  'assets', (SELECT COALESCE(json_agg(json_build_object(
                    'assetNumber', asset.asset_number, 'serialNumber', asset.serial_number,
                    'status', asset.status, 'condition', asset.condition,
                    'returnedAt', assignment.returned_at, 'returnCondition', assignment.return_condition
                  ) ORDER BY asset.asset_number), '[]'::json)
                    FROM borrowing_asset_assignments assignment
                    JOIN inventory_assets asset ON asset.id=assignment.asset_id
                    WHERE assignment.request_id=br.id AND assignment.inventory_id=bri.inventory_id),
                  'goodQuantity', COALESCE(returned.good_quantity, 0),
                  'damagedQuantity', COALESCE(returned.damaged_quantity, 0),
                  'missingQuantity', COALESCE(returned.missing_quantity, 0),
                  'accountedQuantity', COALESCE(returned.accounted_quantity, 0),
                  'outstandingQuantity', GREATEST(0, bri.quantity - COALESCE(returned.accounted_quantity, 0))
                ) ORDER BY bri.inventory_id),
                '[]'::json
              ) AS items
             FROM borrow_request_items bri
             LEFT JOIN inventory ON inventory.id = bri.inventory_id
             LEFT JOIN LATERAL (
               SELECT SUM(good_quantity)::integer AS good_quantity,
                      SUM(damaged_quantity)::integer AS damaged_quantity,
                      SUM(missing_quantity)::integer AS missing_quantity,
                      SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted_quantity
                 FROM borrowing_return_items history
                WHERE history.request_id = bri.request_id AND history.inventory_id = bri.inventory_id
             ) returned ON true
            WHERE bri.request_id = br.id AND bri.inventory_id IS NOT NULL
         ) request_items
        WHERE ($1::boolean = false OR br.user_id = $2::uuid)
          AND ($3::boolean = false OR br.assigned_professor_user_id = $2::uuid)
          AND ($4::boolean = false OR br.department_id = $5::bigint)
        ORDER BY br.created_at DESC, br.id DESC`;

const queries = Object.freeze({ baseline, optimized });
function borrowListParameters(user) {
  return [user.role === "student", user.id, user.role === "professor",
    ["staff", "department_head"].includes(user.role), user.department_id];
}
module.exports = { queries, borrowListParameters };
