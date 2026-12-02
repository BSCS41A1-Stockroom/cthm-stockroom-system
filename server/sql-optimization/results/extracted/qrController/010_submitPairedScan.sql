UPDATE public.qr_scanner_sessions SET status='scanned', scanned_user_id=$2,
              scan_sequence=scan_sequence+1, updated_at=now() WHERE id=$1
