INSERT INTO public.accountability_cases
            (request_id,return_id,inventory_id,user_id,incident_type,affected_quantity,description,evidence_notes,opened_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8)
           ON CONFLICT (return_id,inventory_id,incident_type) WHERE return_id IS NOT NULL DO NOTHING
           RETURNING id,case_number
