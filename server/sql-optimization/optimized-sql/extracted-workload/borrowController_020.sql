WITH returned_totals AS (
  SELECT request_id, inventory_id,
         SUM(good_quantity)::integer AS good_quantity,
         SUM(damaged_quantity)::integer AS damaged_quantity,
         SUM(missing_quantity)::integer AS missing_quantity,
         SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted_quantity
  FROM public.borrowing_return_items
  GROUP BY request_id, inventory_id
),
borrow_items AS (
  SELECT bri.request_id,
         COALESCE(
           json_agg(
             json_build_object(
               'name', inventory.item_name,
               'inventoryId', bri.inventory_id,
               'quantity', bri.quantity,
               'trackingType', inventory.tracking_type,
               'assets', (
                 SELECT COALESCE(
                   json_agg(
                     json_build_object(
                       'assetNumber', asset.asset_number,
                       'serialNumber', asset.serial_number,
                       'status', asset.status,
                       'condition', asset.condition,
                       'returnedAt', assignment.returned_at,
                       'returnCondition', assignment.return_condition
                     ) ORDER BY asset.asset_number
                   ),
                   '[]'::json
                 )
                 FROM public.borrowing_asset_assignments assignment
                 JOIN public.inventory_assets asset ON asset.id=assignment.asset_id
                 WHERE assignment.request_id=bri.request_id
                   AND assignment.inventory_id=bri.inventory_id
               ),
               'goodQuantity', COALESCE(returned.good_quantity, 0),
               'damagedQuantity', COALESCE(returned.damaged_quantity, 0),
               'missingQuantity', COALESCE(returned.missing_quantity, 0),
               'accountedQuantity', COALESCE(returned.accounted_quantity, 0),
               'outstandingQuantity',
                 GREATEST(0, bri.quantity - COALESCE(returned.accounted_quantity, 0))
             ) ORDER BY bri.inventory_id
           ) FILTER (WHERE bri.inventory_id IS NOT NULL),
           '[]'::json
         ) AS items
  FROM public.borrow_request_items bri
  JOIN public.inventory inventory ON inventory.id=bri.inventory_id
  LEFT JOIN returned_totals returned
    ON returned.request_id=bri.request_id
   AND returned.inventory_id=bri.inventory_id
  GROUP BY bri.request_id
)
SELECT br.id, br.replaces_request_id, br.student_name, br.student_id, br.borrow_date,
       br.return_date, br.start_time, br.end_time, br.actual_returned_at, br.purpose, br.status, br.created_at,
       br.cancelled_by, br.cancelled_at, br.cancellation_reason, br.cancellation_type,
       canceller.full_name AS cancelled_by_name,
       br.department_id, department.name AS department_name, department.code AS department_code,
       br.section_id, section.name AS section_name, br.assigned_professor_user_id,
       professor.full_name AS assigned_professor_name,
       professor_authz.status AS authorization_status,
       professor_authz.review_token AS authorization_token,
       professor_authz.professor_name,
       professor_authz.authorized_at,
       custodian_authz.verified_name AS custodian_verified_name,
       custodian_authz.verified_at AS custodian_verified_at,
       custodian_authz.approved_name AS custodian_approved_name,
       custodian_authz.approved_at AS custodian_approved_at,
       release_signature.staff_name AS released_name,
       release_signature.signed_at AS released_at,
       return_signature.staff_name AS returned_name,
       return_signature.signed_at AS returned_at,
       (br.status='Borrowed' AND br.return_date < (now() AT TIME ZONE 'Asia/Manila')::date) AS overdue,
       (SELECT closure.title
          FROM public.calendar_closures closure
         WHERE closure.is_active=true
           AND (closure.department_id IS NULL OR closure.department_id=br.department_id)
           AND (closure.start_date + COALESCE(closure.start_time,time '00:00'))
             < (CASE WHEN br.end_time IS NULL THEN (br.return_date+1)::timestamp ELSE br.return_date+br.end_time END)
           AND (br.borrow_date+COALESCE(br.start_time,time '00:00'))
             < (CASE WHEN closure.end_time IS NULL THEN (closure.end_date+1)::timestamp ELSE closure.end_date+closure.end_time END)
         ORDER BY closure.start_date, closure.id LIMIT 1) AS calendar_disruption,
       COALESCE(borrow_items.items,'[]'::json) AS items
FROM public.borrow_requests br
LEFT JOIN public.academic_departments department ON department.id=br.department_id
LEFT JOIN public.academic_sections section ON section.id=br.section_id
LEFT JOIN public.profiles professor ON professor.user_id=br.assigned_professor_user_id
LEFT JOIN public.profiles canceller ON canceller.user_id=br.cancelled_by
LEFT JOIN public.borrow_request_authorizations professor_authz
  ON professor_authz.request_id=br.id
LEFT JOIN public.borrow_request_custodian_authorizations custodian_authz
  ON custodian_authz.request_id=br.id
LEFT JOIN LATERAL (
  SELECT signature.staff_name,signature.signed_at
  FROM public.borrowing_transaction_signatures signature
  WHERE signature.request_id=br.id
    AND signature.transaction_type='release'
  LIMIT 1
) release_signature ON true
LEFT JOIN LATERAL (
  SELECT signature.staff_name,signature.signed_at
  FROM public.borrowing_transaction_signatures signature
  WHERE signature.request_id=br.id
    AND signature.transaction_type='return'
  ORDER BY signature.signed_at DESC,signature.id DESC
  LIMIT 1
) return_signature ON true
LEFT JOIN borrow_items ON borrow_items.request_id=br.id
WHERE ($1::boolean=false OR br.user_id=$2::uuid)
  AND ($3::boolean=false OR br.assigned_professor_user_id=$2::uuid)
  AND ($4::boolean=false OR br.department_id=$5::bigint)
ORDER BY br.created_at DESC, br.id DESC
