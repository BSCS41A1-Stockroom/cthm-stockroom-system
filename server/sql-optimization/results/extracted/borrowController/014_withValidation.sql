SELECT signature.image_data,signature.mime_type,signature.image_hash,profile.full_name
        FROM public.student_signatures signature JOIN public.profiles profile ON profile.user_id=signature.student_user_id
        WHERE signature.student_user_id=$1 AND profile.role='student' AND profile.is_active=true FOR UPDATE OF signature
