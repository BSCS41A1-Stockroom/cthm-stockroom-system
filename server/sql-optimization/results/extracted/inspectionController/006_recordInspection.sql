UPDATE public.inventory SET breakage=breakage+1, updated_at=now() WHERE id=$1 RETURNING id
