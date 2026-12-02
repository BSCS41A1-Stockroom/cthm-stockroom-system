UPDATE public.profiles SET qr_status='active', qr_issued_at=now(), qr_issued_by=$2, qr_revoked_at=null, qr_revocation_reason=null, updated_at=now() WHERE user_id=$1 RETURNING *
