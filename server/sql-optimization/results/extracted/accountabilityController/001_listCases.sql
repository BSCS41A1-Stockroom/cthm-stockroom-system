SELECT accountability.id,accountability.case_number,accountability.request_id,accountability.return_id,
              accountability.incident_type,accountability.affected_quantity,accountability.description,
              accountability.evidence_notes,accountability.status,accountability.resolution_type,
              accountability.resolution_note,accountability.amount,accountability.created_at,
              accountability.updated_at,accountability.resolved_at,inventory.item_name,
              request.student_name,request.student_id
         FROM public.accountability_cases accountability
         JOIN public.inventory inventory ON inventory.id=accountability.inventory_id
         JOIN public.borrow_requests request ON request.id=accountability.request_id
        WHERE (NOT $1::boolean OR accountability.user_id=$2::uuid)
          AND ($3::boolean=false OR request.department_id=$4::bigint)
        ORDER BY CASE WHEN accountability.status IN ('open','under_review') THEN 0 ELSE 1 END,
                 accountability.created_at DESC,accountability.id DESC
