SELECT authz.review_token,authz.status AS authorization_status,authz.authorized_at,
      authz.professor_name,request.id,request.student_name,request.student_id,request.borrow_date,request.return_date,request.start_time,request.end_time,
      request.purpose,request.status,request.assigned_professor_user_id,profile.full_name AS current_professor_name,
      department.name AS department_name,department.code AS department_code,section.name AS section_name,
      assigned.full_name AS assigned_professor_name,
      EXISTS(SELECT 1 FROM public.professor_signatures signature WHERE signature.professor_user_id=$2) AS signature_configured,
      (SELECT image_data FROM public.professor_signatures signature WHERE signature.professor_user_id=$2) AS current_signature,
      (SELECT mime_type FROM public.professor_signatures signature WHERE signature.professor_user_id=$2) AS current_signature_mime,
      COALESCE(json_agg(json_build_object('inventoryId',item.inventory_id,'name',inventory.item_name,'quantity',item.quantity)
        ORDER BY item.inventory_id) FILTER (WHERE item.inventory_id IS NOT NULL),'[]'::json) AS items
    FROM public.borrow_request_authorizations AS authz
    JOIN public.borrow_requests request ON request.id=authz.request_id
    LEFT JOIN public.borrow_request_items item ON item.request_id=request.id
    LEFT JOIN public.inventory inventory ON inventory.id=item.inventory_id
    LEFT JOIN public.academic_departments department ON department.id=request.department_id
    LEFT JOIN public.academic_sections section ON section.id=request.section_id
    LEFT JOIN public.profiles assigned ON assigned.user_id=request.assigned_professor_user_id
    JOIN public.profiles profile ON profile.user_id=$2
    WHERE authz.review_token=$1 AND request.assigned_professor_user_id=$2
    GROUP BY authz.review_token,authz.status,authz.authorized_at,
      authz.professor_name,request.id,profile.full_name,department.id,section.id,assigned.user_id
