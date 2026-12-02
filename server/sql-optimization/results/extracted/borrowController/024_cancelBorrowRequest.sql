UPDATE public.borrow_requests SET status=$1,cancelled_by=$2,cancelled_at=now(),
         cancellation_reason=$3,cancellation_type=$4,updated_at=now() WHERE id=$5 RETURNING *
