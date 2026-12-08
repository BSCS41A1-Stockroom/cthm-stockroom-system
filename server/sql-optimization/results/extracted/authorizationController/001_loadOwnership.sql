SELECT authz.request_id,request.assigned_professor_user_id
    FROM public.borrow_request_authorizations AS authz
    JOIN public.borrow_requests AS request ON request.id=authz.request_id
    WHERE authz.review_token=$1  /* DYNAMIC: lock ? "FOR UPDATE OF authz,request" : "" */
