SELECT id FROM public.borrow_requests WHERE id=$1 AND ($2::text IN ('admin','professor') OR user_id=$3::uuid)
