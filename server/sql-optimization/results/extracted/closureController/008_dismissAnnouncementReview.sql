UPDATE public.announcement_reviews SET status='dismissed',reviewed_by=$2,reviewed_at=now()
        WHERE id=$1 AND status='pending' RETURNING *
