DELETE FROM public.qr_scanner_sessions WHERE expires_at < now() - interval '1 day'
