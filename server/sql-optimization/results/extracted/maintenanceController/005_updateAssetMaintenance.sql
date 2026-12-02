SELECT * FROM public.asset_maintenance_records WHERE id=$1 AND asset_id=$2 AND inventory_id=$3 FOR UPDATE
