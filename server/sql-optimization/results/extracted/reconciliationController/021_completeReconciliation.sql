UPDATE public.inventory_assets SET condition=$2, status=CASE WHEN $2 IN ('damaged','under_inspection') THEN 'maintenance' ELSE 'available' END, updated_at=now() WHERE id=$1
