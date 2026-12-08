UPDATE public.asset_maintenance_records SET status='completed', repair_notes=COALESCE(repair_notes || E'
','') || $2, completed_by=$3, completed_at=now(), updated_at=now() WHERE asset_id=$1 AND status IN ('under_inspection','under_repair')
