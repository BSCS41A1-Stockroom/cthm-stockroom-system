INSERT INTO public.borrow_request_custodian_authorizations
      (request_id,verified_by,verified_name,verified_signature_image,verified_signature_mime_type,verified_signature_hash,verified_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,now(),now()) ON CONFLICT (request_id) DO UPDATE SET
      verified_by=excluded.verified_by,verified_name=excluded.verified_name,
      verified_signature_image=excluded.verified_signature_image,verified_signature_mime_type=excluded.verified_signature_mime_type,
      verified_signature_hash=excluded.verified_signature_hash,verified_at=excluded.verified_at,updated_at=now()
      WHERE borrow_request_custodian_authorizations.verified_at IS NULL
