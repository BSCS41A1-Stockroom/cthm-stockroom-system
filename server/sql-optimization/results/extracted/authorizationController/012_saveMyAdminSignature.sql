SELECT image_hash,updated_at FROM public.admin_signatures WHERE admin_user_id=$1 FOR UPDATE
