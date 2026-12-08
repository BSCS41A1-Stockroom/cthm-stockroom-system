SELECT user_id, full_name, student_id, role, is_active, qr_public_id, qr_version,
            qr_status, qr_issued_at, qr_last_printed_at, qr_revoked_at, qr_revocation_reason
       FROM public.profiles WHERE user_id=$1 /* DYNAMIC: lock ? " FOR UPDATE" : "" */
