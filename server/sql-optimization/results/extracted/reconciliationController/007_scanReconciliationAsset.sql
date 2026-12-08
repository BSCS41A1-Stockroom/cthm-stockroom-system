UPDATE public.inventory_reconciliation_assets entry SET observed_condition=$3, scanned_at=now(), scanned_by=$4,
         discrepancy_type=CASE WHEN entry.expected_status IN ('missing','retired') THEN 'unexpected'
           WHEN entry.expected_condition<>$3 THEN 'condition_mismatch' ELSE NULL END
       FROM public.inventory_reconciliations session, public.inventory_assets asset
       WHERE entry.reconciliation_id=$1 AND entry.asset_id=asset.id AND asset.qr_public_id=$2
         AND asset.qr_version=$5 AND session.id=entry.reconciliation_id AND session.status='in_progress'
       RETURNING entry.*, asset.asset_number
