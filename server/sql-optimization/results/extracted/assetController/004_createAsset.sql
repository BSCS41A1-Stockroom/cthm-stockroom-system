UPDATE public.inventory_assets SET asset_number=$2, updated_at=now() WHERE id=$1 RETURNING *
