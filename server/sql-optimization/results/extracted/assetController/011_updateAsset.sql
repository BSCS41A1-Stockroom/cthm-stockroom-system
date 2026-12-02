INSERT INTO public.asset_maintenance_records
          (asset_id, inventory_id, source, status, problem_description, assigned_to, opened_by)
         VALUES ($1,$2,'manual','under_inspection',$3,$4,$4)
