SELECT image_hash,updated_at FROM public.custodian_signatures WHERE custodian_user_id=$1 FOR UPDATE
