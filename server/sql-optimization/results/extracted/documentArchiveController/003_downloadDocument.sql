SELECT archive.* FROM public.borrowing_document_archives archive JOIN public.borrow_requests request ON request.id=archive.request_id
      WHERE archive.id=$1 AND ($2='admin' OR ($2='student' AND request.user_id=$3) OR ($2='professor' AND request.assigned_professor_user_id=$3)
        OR ($2='staff' AND request.department_id=$4))
