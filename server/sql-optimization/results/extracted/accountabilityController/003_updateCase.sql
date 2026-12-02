UPDATE public.accountability_cases SET status=$2,resolution_type=$3,resolution_note=$4,amount=$5,
              resolved_by=CASE WHEN $6 THEN $7 ELSE NULL END,resolved_at=CASE WHEN $6 THEN now() ELSE NULL END,updated_at=now()
        WHERE id=$1 RETURNING *
