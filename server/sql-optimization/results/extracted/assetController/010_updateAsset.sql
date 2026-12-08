UPDATE public.inventory_assets SET serial_number=$3, status=$4, condition=$5, maintenance_note=$6,
         last_inspected_at=CASE WHEN $7 THEN now() ELSE last_inspected_at END,
         last_inspected_by=CASE WHEN $7 THEN $8 ELSE last_inspected_by END, updated_at=now()
       WHERE id=$1 AND inventory_id=$2 RETURNING *
