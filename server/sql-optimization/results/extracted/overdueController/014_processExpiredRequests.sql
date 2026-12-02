UPDATE public.borrow_requests SET status='Expired', updated_at=now() WHERE id=$1
