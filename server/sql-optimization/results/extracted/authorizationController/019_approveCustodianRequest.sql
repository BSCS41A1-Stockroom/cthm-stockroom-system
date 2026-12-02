UPDATE public.borrow_requests SET status='Approved',approved_by=$2,approved_at=$3::timestamptz,updated_at=now() WHERE id=$1 AND status='Validated'
