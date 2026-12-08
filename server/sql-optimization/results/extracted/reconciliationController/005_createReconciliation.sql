INSERT INTO public.inventory_reconciliation_assets (reconciliation_id, asset_id, inventory_id, expected_status, expected_condition)
       SELECT $1,id,inventory_id,status,condition FROM public.inventory_assets WHERE status <> 'borrowed'
