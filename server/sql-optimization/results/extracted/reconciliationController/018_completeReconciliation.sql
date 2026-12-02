UPDATE public.inventory_assets SET status=$2, condition=$3, maintenance_note=NULL, updated_at=now() WHERE id=$1
