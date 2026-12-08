SELECT asset.id, asset.asset_number, inventory.item_name, asset.next_inspection_date::text,
              (asset.next_inspection_date-(now() AT TIME ZONE 'Asia/Manila')::date)::integer AS days_remaining,
              (now() AT TIME ZONE 'Asia/Manila')::date::text AS notification_date
         FROM public.inventory_assets asset JOIN public.inventory inventory ON inventory.id=asset.inventory_id
        WHERE asset.status='available' AND asset.next_inspection_date IS NOT NULL
          AND asset.next_inspection_date <= (now() AT TIME ZONE 'Asia/Manila')::date+7
        ORDER BY asset.next_inspection_date, asset.id
