SELECT authz.*,request.status AS request_status,request.user_id,request.student_name,request.student_id,
        request.borrow_date,request.return_date,request.start_time,request.end_time,request.purpose,request.department_id,request.assigned_professor_user_id,
        department.name AS department_name,section.name AS section_name,profile.full_name,
        signature.image_data,signature.mime_type,signature.image_hash
      FROM public.borrow_request_authorizations AS authz JOIN public.borrow_requests request ON request.id=authz.request_id
      LEFT JOIN public.academic_departments department ON department.id=request.department_id
      LEFT JOIN public.academic_sections section ON section.id=request.section_id
      JOIN public.profiles profile ON profile.user_id=$2 LEFT JOIN public.professor_signatures signature ON signature.professor_user_id=$2
      WHERE authz.review_token=$1 FOR UPDATE OF authz,request
