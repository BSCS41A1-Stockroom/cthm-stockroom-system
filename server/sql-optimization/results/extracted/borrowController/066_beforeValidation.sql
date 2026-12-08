UPDATE public.inventory SET reserved_quantity=reserved_quantity-$1,updated_at=now()
              WHERE id=$2 AND reserved_quantity >= $1 RETURNING id
