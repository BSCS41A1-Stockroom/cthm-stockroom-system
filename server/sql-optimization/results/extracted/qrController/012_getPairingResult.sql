SELECT session.*, profile.full_name, profile.student_id, profile.role, profile.is_active,
              profile.qr_version, profile.qr_status, profile.qr_revoked_at
         FROM public.qr_scanner_sessions session
         LEFT JOIN public.profiles profile ON profile.user_id=session.scanned_user_id
        WHERE session.id=$1 AND session.staff_user_id=$2
