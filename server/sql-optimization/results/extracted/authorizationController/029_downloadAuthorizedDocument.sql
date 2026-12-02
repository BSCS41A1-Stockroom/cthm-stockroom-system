SELECT authz.*,custodian.*,borrower.student_name AS borrower_name,borrower.consented_at AS borrower_consented_at,
        borrower.signature_image AS borrower_signature_image,borrower.signature_mime_type AS borrower_signature_mime_type,
        released.staff_name AS released_name,released.signed_at AS released_at,
        released.signature_image AS released_signature_image,released.signature_mime_type AS released_signature_mime_type,
        returned.staff_name AS returned_name,returned.signed_at AS returned_at,returned.signature_image AS returned_signature_image,
        returned.signature_mime_type AS returned_signature_mime_type,
        request.student_name,request.student_id,request.borrow_date,request.return_date,request.purpose,request.status AS request_status,
        request.created_at AS request_created_at,department.name AS department_name,section.name AS section_name,
        COALESCE(json_agg(json_build_object('description',inventory.item_name,'quantity',item.quantity,
          'released',CASE WHEN request.status IN ('Borrowed','Returned') THEN item.quantity::text ELSE '' END,
          'returned',COALESCE((SELECT SUM(returned_item.good_quantity+returned_item.damaged_quantity+returned_item.missing_quantity)::text
            FROM public.borrowing_return_items returned_item WHERE returned_item.request_id=request.id AND returned_item.inventory_id=item.inventory_id),''),
          'unreturned',CASE WHEN request.status IN ('Borrowed','Returned') THEN GREATEST(0,item.quantity-COALESCE((SELECT SUM(returned_item.good_quantity+returned_item.damaged_quantity+returned_item.missing_quantity)
            FROM public.borrowing_return_items returned_item WHERE returned_item.request_id=request.id AND returned_item.inventory_id=item.inventory_id),0))::text ELSE '' END,
          'remarks',COALESCE((SELECT string_agg(nullif(trim(returned_item.condition_note),''),'; ' ORDER BY returned_item.id)
            FROM public.borrowing_return_items returned_item WHERE returned_item.request_id=request.id AND returned_item.inventory_id=item.inventory_id),'')
          ) ORDER BY item.inventory_id),'[]'::json) AS items
      FROM public.borrow_request_authorizations AS authz JOIN public.borrow_requests request ON request.id=authz.request_id
      LEFT JOIN public.borrow_request_student_signatures borrower ON borrower.request_id=request.id
      LEFT JOIN public.borrow_request_custodian_authorizations custodian ON custodian.request_id=request.id
      LEFT JOIN public.borrowing_transaction_signatures released ON released.request_id=request.id AND released.transaction_type='release'
      LEFT JOIN LATERAL (SELECT latest.* FROM public.borrowing_transaction_signatures latest
        WHERE latest.request_id=request.id AND latest.transaction_type='return' ORDER BY latest.signed_at DESC,latest.id DESC LIMIT 1) returned ON true
      LEFT JOIN public.academic_departments department ON department.id=request.department_id
      LEFT JOIN public.academic_sections section ON section.id=request.section_id
      JOIN public.borrow_request_items item ON item.request_id=request.id JOIN public.inventory inventory ON inventory.id=item.inventory_id
      WHERE authz.review_token=$1 AND authz.status='authorized'
        AND ($2::boolean OR request.assigned_professor_user_id=$3::uuid OR request.user_id=$3::uuid
          OR ($4::boolean AND request.department_id=$5::bigint))
      GROUP BY authz.request_id,custodian.request_id,borrower.request_id,released.id,returned.id,returned.staff_name,returned.signed_at,
        returned.signature_image,returned.signature_mime_type,request.id,department.id,section.id
