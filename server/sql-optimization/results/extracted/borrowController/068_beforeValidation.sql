UPDATE public.borrow_request_authorizations SET status='rejected',rejected_at=now(),
               rejection_reason='Replaced due to calendar closure',updated_at=now()
              WHERE request_id=$1 AND status='awaiting'
