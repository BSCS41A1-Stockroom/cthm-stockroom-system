SELECT request.id,request.user_id,request.student_name,request.student_id,request.borrow_date,
        request.return_date,request.start_time,request.end_time,request.purpose,request.status,request.department_id,department.name AS department_name,
        section.name AS section_name,professor.professor_name,custodian.verified_by,custodian.verified_name,
        custodian.verified_at,custodian.verified_signature_hash,custodian.approved_at,
        signature.image_data AS current_signature,signature.mime_type AS current_signature_mime,
        signature.image_hash AS current_signature_hash,head_profile.full_name AS current_custodian_head_name
      FROM public.borrow_requests request
      JOIN public.borrow_request_authorizations professor ON professor.request_id=request.id AND professor.status='authorized'
      JOIN public.borrow_request_custodian_authorizations custodian ON custodian.request_id=request.id
      JOIN public.profiles head_profile ON head_profile.user_id=$2 AND head_profile.role='admin' AND head_profile.is_active=true
      LEFT JOIN public.admin_signatures signature ON signature.admin_user_id=$2
      LEFT JOIN public.academic_departments department ON department.id=request.department_id
      LEFT JOIN public.academic_sections section ON section.id=request.section_id
      WHERE request.id=$1 FOR UPDATE OF request
