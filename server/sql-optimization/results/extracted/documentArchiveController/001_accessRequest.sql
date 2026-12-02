SELECT request.id FROM public.borrow_requests request WHERE request.id=$1 AND
    ($2='admin' OR ($2='student' AND request.user_id=$3) OR ($2='professor' AND request.assigned_professor_user_id=$3)
      OR ($2='staff' AND request.department_id=$4))
