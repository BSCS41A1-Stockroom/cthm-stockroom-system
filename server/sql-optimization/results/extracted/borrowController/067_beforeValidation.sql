UPDATE public.borrow_requests SET status='Withdrawn',cancelled_by=$2,cancelled_at=now(),
             cancellation_reason=$3,cancellation_type='withdrawn',updated_at=now() WHERE id=$1
