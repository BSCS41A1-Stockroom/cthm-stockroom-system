UPDATE public.borrow_request_authorizations
              SET status='rejected',
                  professor_user_id=$2,
                  professor_name=$3,
                  rejected_at=now(),
                  rejection_reason=$4,
                  updated_at=now()
            WHERE request_id=$1
              AND status='awaiting'
