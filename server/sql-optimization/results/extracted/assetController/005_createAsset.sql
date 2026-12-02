UPDATE public.inventory SET quantity=quantity+1, updated_at=now() WHERE id=$1
