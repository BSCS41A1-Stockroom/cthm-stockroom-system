WITH review_items AS (
  SELECT item.request_id,
         COALESCE(
           json_agg(
             json_build_object(
               'inventoryId',item.inventory_id,
               'name',inventory.item_name,
               'quantity',item.quantity
             ) ORDER BY item.inventory_id
           ) FILTER (WHERE item.inventory_id IS NOT NULL),
           '[]'::json
         ) AS items
  FROM public.borrow_request_items item
  LEFT JOIN public.inventory inventory ON inventory.id=item.inventory_id
  GROUP BY item.request_id
)
SELECT authz.review_token,authz.status AS authorization_status,authz.authorized_at,
      authz.professor_name,request.id,request.student_name,request.student_id,request.borrow_date,request.return_date,request.start_time,request.end_time,
      request.purpose,request.status,request.assigned_professor_user_id,profile.full_name AS current_professor_name,
      department.name AS department_name,department.code AS department_code,section.name AS section_name,
      assigned.full_name AS assigned_professor_name,
      (signature.professor_user_id IS NOT NULL) AS signature_configured,
      signature.image_data AS current_signature,
      signature.mime_type AS current_signature_mime,
      COALESCE(review_items.items,'[]'::json) AS items
    FROM public.borrow_request_authorizations AS authz
    JOIN public.borrow_requests request ON request.id=authz.request_id
    LEFT JOIN review_items ON review_items.request_id=request.id
    LEFT JOIN public.academic_departments department ON department.id=request.department_id
    LEFT JOIN public.academic_sections section ON section.id=request.section_id
    LEFT JOIN public.profiles assigned ON assigned.user_id=request.assigned_professor_user_id
    JOIN public.profiles profile ON profile.user_id=$2
    LEFT JOIN public.professor_signatures signature ON signature.professor_user_id=profile.user_id
    WHERE authz.review_token=$1 AND request.assigned_professor_user_id=$2