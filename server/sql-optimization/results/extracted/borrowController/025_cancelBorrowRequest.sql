UPDATE public.borrow_request_authorizations SET status='rejected',rejected_at=coalesce(rejected_at,now()),
         rejection_reason=$2,updated_at=now() WHERE request_id=$1
