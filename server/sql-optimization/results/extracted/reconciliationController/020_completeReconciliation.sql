UPDATE public.inventory SET breakage=breakage+$2, defective=defective+$3, updated_at=now() WHERE id=$1 AND breakage+$2>=0 AND defective+$3>=0 RETURNING *
