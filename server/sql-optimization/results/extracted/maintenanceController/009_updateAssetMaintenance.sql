UPDATE public.asset_maintenance_records SET status=$2, repair_notes=$3, due_date=$4, cost=$5,
         assigned_to=COALESCE(assigned_to,$6), completed_by=CASE WHEN $7 THEN $6 ELSE NULL END,
         completed_at=CASE WHEN $7 THEN now() ELSE NULL END, updated_at=now() WHERE id=$1 RETURNING *
