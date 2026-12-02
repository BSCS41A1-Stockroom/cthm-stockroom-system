UPDATE public.borrow_requests SET status='Validated',updated_at=now() WHERE id=$1
