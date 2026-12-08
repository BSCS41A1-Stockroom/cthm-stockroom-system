UPDATE public.qr_scanner_sessions SET status='closed', updated_at=now()
        WHERE id=$1 AND staff_user_id=$2 RETURNING id
