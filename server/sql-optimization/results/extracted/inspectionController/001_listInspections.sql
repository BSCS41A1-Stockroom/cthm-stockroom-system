SELECT asset.*, inventory.item_name FROM public.inventory_assets asset JOIN public.inventory inventory ON inventory.id=asset.inventory_id WHERE asset.id=$1 AND asset.inventory_id=$2
