UPDATE public.profiles SET qr_last_printed_at=now(), qr_last_printed_by=$2, updated_at=now() WHERE user_id=$1 RETURNING *
