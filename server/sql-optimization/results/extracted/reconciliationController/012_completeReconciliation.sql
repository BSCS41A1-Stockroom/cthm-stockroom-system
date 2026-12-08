UPDATE public.inventory_reconciliation_assets SET discrepancy_type='not_found' WHERE reconciliation_id=$1 AND scanned_at IS NULL AND expected_status IN ('available','maintenance')
