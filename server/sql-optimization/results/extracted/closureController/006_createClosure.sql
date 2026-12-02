UPDATE public.announcement_reviews SET status='confirmed',reviewed_by=$2,reviewed_at=now(),closure_id=$3
        WHERE id=$1
