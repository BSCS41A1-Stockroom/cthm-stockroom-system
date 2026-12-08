SELECT asset.*, inventory.item_name, inventory.tracking_type FROM public.inventory_assets asset
       JOIN public.inventory inventory ON inventory.id=asset.inventory_id
       LEFT JOIN public.laboratory_rooms room ON room.id=inventory.room_id
       WHERE asset.qr_public_id=$1 AND ($2::boolean=false OR room.department_id=$3::bigint)
