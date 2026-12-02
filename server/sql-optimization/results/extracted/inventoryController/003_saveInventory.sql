SELECT count(*)::integer AS count
          FROM public.inventory_assets
          WHERE inventory_id = $1
