SELECT id FROM public.asset_maintenance_records WHERE asset_id=$1 AND status IN ('under_inspection','under_repair') LIMIT 1
