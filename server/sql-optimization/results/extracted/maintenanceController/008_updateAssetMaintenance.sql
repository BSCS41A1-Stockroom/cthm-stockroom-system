UPDATE public.inventory_assets SET maintenance_note=$2, last_inspected_at=now(), last_inspected_by=$3, updated_at=now() WHERE id=$1
