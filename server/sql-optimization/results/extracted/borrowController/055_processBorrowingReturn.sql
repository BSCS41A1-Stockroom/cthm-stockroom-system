INSERT INTO public.asset_maintenance_records
            (asset_id, inventory_id, source, status, problem_description, opened_by)
           SELECT $1,$2,'damaged_return','under_inspection',$3,$4
           WHERE NOT EXISTS (SELECT 1 FROM public.asset_maintenance_records WHERE asset_id=$1 AND status IN ('under_inspection','under_repair'))
