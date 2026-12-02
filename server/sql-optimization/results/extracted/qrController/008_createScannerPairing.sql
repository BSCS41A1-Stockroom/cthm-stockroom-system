INSERT INTO public.qr_scanner_sessions (staff_user_id, secret_hash, scan_mode, expires_at)
       VALUES ($1,$2,$3,now()+interval '5 minutes') RETURNING id, scan_mode, expires_at
