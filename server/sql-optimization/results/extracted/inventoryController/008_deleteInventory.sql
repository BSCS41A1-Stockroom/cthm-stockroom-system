SELECT 1
      FROM public.inventory_assets
      WHERE inventory_id = $1
      LIMIT 1
