INSERT INTO public.announcement_reviews
        (caption,source_url,source_fingerprint,possible_suspension,suggested_start_date,suggested_end_date,warnings,submitted_by,suspension_scope,evidence)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb)
       ON CONFLICT (source_fingerprint) WHERE status IN ('pending','confirmed') DO NOTHING
       RETURNING *
