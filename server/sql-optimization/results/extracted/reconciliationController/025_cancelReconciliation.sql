UPDATE public.inventory_reconciliations SET status='cancelled', completed_by=$2, completed_at=now() WHERE id=$1 AND status='in_progress' RETURNING *
