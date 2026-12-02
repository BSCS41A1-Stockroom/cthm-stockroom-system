SELECT authz.request_id,authz.status AS authorization_status,
        request.status AS request_status,request.user_id,request.assigned_professor_user_id,profile.full_name
      FROM public.borrow_request_authorizations authz
      JOIN public.borrow_requests request ON request.id=authz.request_id
      JOIN public.profiles profile ON profile.user_id=$2
      WHERE authz.review_token=$1 FOR UPDATE OF authz,request
