UPDATE public.inventory_reconciliations SET status='completed', completed_by=$2, completed_at=now(), apply_adjustments=$3, adjustment_reason=$4 WHERE id=$1 RETURNING *
