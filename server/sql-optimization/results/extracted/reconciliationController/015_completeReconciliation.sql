UPDATE public.inventory_assets SET status='missing', condition='missing', maintenance_note=$2, updated_at=now() WHERE id=$1
