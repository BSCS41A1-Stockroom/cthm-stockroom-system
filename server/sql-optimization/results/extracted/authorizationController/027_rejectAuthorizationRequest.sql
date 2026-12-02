UPDATE public.borrow_requests
      SET status='Rejected',updated_at=now() WHERE id=$1
