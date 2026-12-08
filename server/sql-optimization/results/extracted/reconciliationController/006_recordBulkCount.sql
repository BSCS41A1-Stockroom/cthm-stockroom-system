UPDATE public.inventory_reconciliation_items entry SET counted_on_hand=$3, discrepancy=$3-expected_on_hand
       FROM public.inventory_reconciliations session WHERE entry.reconciliation_id=$1 AND entry.inventory_id=$2
         AND entry.tracking_type='bulk' AND session.id=entry.reconciliation_id AND session.status='in_progress' RETURNING entry.*
