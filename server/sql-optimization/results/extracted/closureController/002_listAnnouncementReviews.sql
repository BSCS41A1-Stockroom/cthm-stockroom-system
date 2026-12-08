SELECT review.*, profile.full_name AS submitted_by_name, closure.title AS closure_title
         FROM public.announcement_reviews review
         LEFT JOIN public.profiles profile ON profile.user_id=review.submitted_by
         LEFT JOIN public.calendar_closures closure ON closure.id=review.closure_id
        ORDER BY (review.status='pending') DESC, review.created_at DESC, review.id DESC LIMIT 100
