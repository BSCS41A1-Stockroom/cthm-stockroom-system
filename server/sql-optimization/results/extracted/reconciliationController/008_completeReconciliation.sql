SELECT * FROM public.inventory_reconciliation_items WHERE reconciliation_id=$1 ORDER BY inventory_id FOR UPDATE
