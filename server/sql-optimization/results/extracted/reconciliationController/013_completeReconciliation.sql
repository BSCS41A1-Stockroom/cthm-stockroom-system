UPDATE public.inventory SET quantity=quantity+$2, updated_at=now() WHERE id=$1
