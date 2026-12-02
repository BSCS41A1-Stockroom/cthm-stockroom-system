WITH local_day AS MATERIALIZED (
  SELECT (now() AT TIME ZONE 'Asia/Manila')::date AS today
)
SELECT asset.id, asset.asset_number, inventory.item_name, asset.next_inspection_date::text,
       (asset.next_inspection_date-local_day.today)::integer AS days_remaining,
       local_day.today::text AS notification_date
  FROM public.inventory_assets asset
  JOIN public.inventory inventory ON inventory.id=asset.inventory_id
  CROSS JOIN local_day
 WHERE asset.status='available'
   AND asset.next_inspection_date IS NOT NULL
   AND asset.next_inspection_date <= local_day.today+7
 ORDER BY asset.next_inspection_date, asset.id
