INSERT INTO public.serialized_asset_incidents (request_id, assignment_id, asset_id, reason, reported_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id
