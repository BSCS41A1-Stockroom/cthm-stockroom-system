SELECT profile.full_name,
      COALESCE(custodian.image_data, admin.image_data) AS image_data,
      COALESCE(custodian.mime_type, admin.mime_type) AS mime_type,
      COALESCE(custodian.image_hash, admin.image_hash) AS image_hash
    FROM public.profiles profile
    LEFT JOIN public.custodian_signatures custodian ON custodian.custodian_user_id=profile.user_id
    LEFT JOIN public.admin_signatures admin ON admin.admin_user_id=profile.user_id
    WHERE profile.user_id=$1
      AND profile.role IN ('staff','admin')
      AND profile.is_active=true
