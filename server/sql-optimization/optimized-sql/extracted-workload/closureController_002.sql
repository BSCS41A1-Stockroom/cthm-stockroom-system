WITH page AS MATERIALIZED (
  SELECT review.*
    FROM public.announcement_reviews review
   ORDER BY (review.status='pending') DESC, review.created_at DESC, review.id DESC
   LIMIT 100
)
SELECT page.*, profile.full_name AS submitted_by_name, closure.title AS closure_title
  FROM page
  LEFT JOIN public.profiles profile ON profile.user_id=page.submitted_by
  LEFT JOIN public.calendar_closures closure ON closure.id=page.closure_id
 ORDER BY (page.status='pending') DESC, page.created_at DESC, page.id DESC
