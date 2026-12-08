UPDATE public.inventory SET missing=missing-1, breakage=breakage+$2, defective=defective+$3, updated_at=now() WHERE id=$1 AND missing>0 RETURNING *
