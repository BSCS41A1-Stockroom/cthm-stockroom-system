UPDATE public.qr_scanner_sessions SET status='connected', updated_at=now()
        WHERE id=$1 AND staff_user_id=$2 AND secret_hash=$3 AND status IN ('waiting','connected') AND expires_at>now()
        RETURNING id, expires_at
