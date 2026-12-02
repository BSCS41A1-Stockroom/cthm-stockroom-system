UPDATE public.profiles SET qr_status='revoked', qr_version=qr_version+1, qr_revoked_at=now(), qr_revocation_reason=$2, updated_at=now() WHERE user_id=$1 RETURNING *
