INSERT INTO public.professor_signatures (professor_user_id,image_data,mime_type,image_hash,updated_at)
      VALUES ($1,$2,$3,$4,now()) ON CONFLICT (professor_user_id) DO UPDATE SET image_data=excluded.image_data,mime_type=excluded.mime_type,image_hash=excluded.image_hash,updated_at=now()
