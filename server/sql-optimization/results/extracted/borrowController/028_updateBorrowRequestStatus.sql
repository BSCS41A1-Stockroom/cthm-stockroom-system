SELECT
             is_active,
             qr_status,
             qr_version,
             qr_revoked_at
             FROM public.profiles
            WHERE user_id = $1
