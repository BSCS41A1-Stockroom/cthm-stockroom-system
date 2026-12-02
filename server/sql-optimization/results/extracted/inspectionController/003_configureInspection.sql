UPDATE public.inventory_assets SET inspection_interval_days=$3,
         next_inspection_date=CASE WHEN $3::integer IS NULL THEN NULL WHEN last_inspected_at IS NULL THEN (now() AT TIME ZONE 'Asia/Manila')::date ELSE (last_inspected_at AT TIME ZONE 'Asia/Manila')::date+$3 END, updated_at=now()
       WHERE id=$1 AND inventory_id=$2 AND status<>'retired' RETURNING *
