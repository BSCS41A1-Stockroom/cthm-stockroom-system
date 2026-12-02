SELECT image_hash,updated_at FROM public.student_signatures WHERE student_user_id=$1 FOR UPDATE
