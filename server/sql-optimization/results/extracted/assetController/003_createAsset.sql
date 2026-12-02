INSERT INTO public.inventory_assets (inventory_id, asset_number, serial_number, created_by)
       VALUES ($1, 'PENDING-' || gen_random_uuid()::text, $2, $3) RETURNING *
