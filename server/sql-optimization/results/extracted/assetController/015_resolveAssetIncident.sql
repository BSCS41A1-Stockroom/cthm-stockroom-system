UPDATE public.inventory SET quantity=quantity-$2, missing=missing-1, updated_at=now()
        WHERE id=$1 AND missing>=1 AND quantity-$2>=0 RETURNING id
