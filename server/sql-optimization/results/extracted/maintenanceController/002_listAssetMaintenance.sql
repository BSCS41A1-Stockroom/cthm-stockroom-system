SELECT record.*, profile.full_name AS assigned_name, (now() AT TIME ZONE 'Asia/Manila')::date::text AS today
         FROM public.asset_maintenance_records record
         LEFT JOIN public.profiles profile ON profile.user_id=record.assigned_to
        WHERE record.asset_id=$1 AND record.inventory_id=$2
        ORDER BY record.opened_at DESC, record.id DESC
