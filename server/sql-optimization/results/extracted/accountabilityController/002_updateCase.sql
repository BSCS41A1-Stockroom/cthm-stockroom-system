SELECT accountability.* FROM public.accountability_cases accountability
      JOIN public.borrow_requests request ON request.id=accountability.request_id
      WHERE accountability.id=$1 AND ($2::boolean=false OR request.department_id=$3::bigint) FOR UPDATE OF accountability
