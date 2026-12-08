SELECT request.id,request.user_id,request.student_name,request.student_id,request.borrow_date,
      request.return_date,request.purpose,request.status,request.department_id,department.name AS department_name,
      section.name AS section_name,professor.professor_name,professor.authorized_at AS professor_authorized_at,
      custodian.verified_by,custodian.verified_name,custodian.verified_at,
      custodian.verified_signature_hash,
      custodian.approved_by,custodian.approved_name,custodian.approved_at,
      signature.image_data AS current_signature,signature.mime_type AS current_signature_mime,
      signature.image_hash AS current_signature_hash,staff_profile.full_name AS current_staff_name
    FROM public.borrow_requests request
    JOIN public.borrow_request_authorizations professor ON professor.request_id=request.id AND professor.status='authorized'
    JOIN public.profiles staff_profile ON staff_profile.user_id=$2 AND staff_profile.role='staff' AND staff_profile.is_active=true
    LEFT JOIN public.academic_departments department ON department.id=request.department_id
    LEFT JOIN public.academic_sections section ON section.id=request.section_id
    LEFT JOIN public.borrow_request_custodian_authorizations custodian ON custodian.request_id=request.id
    LEFT JOIN public.custodian_signatures signature ON signature.custodian_user_id=$2
    WHERE request.id=$1 AND request.department_id=staff_profile.department_id
     /* DYNAMIC: lock ? "FOR UPDATE OF request" : "" */
