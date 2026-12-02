UPDATE public.inventory_assets SET status=$2, condition=$3, maintenance_note=NULL,
         last_inspected_at=CASE WHEN $2='available' THEN now() ELSE last_inspected_at END,
         last_inspected_by=CASE WHEN $2='available' THEN $4 ELSE last_inspected_by END, updated_at=now() WHERE id=$1
