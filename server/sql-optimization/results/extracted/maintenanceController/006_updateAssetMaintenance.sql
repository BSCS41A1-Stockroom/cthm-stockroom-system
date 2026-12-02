UPDATE public.inventory SET quantity=quantity-$2, breakage=breakage-$3, defective=defective-$4, updated_at=now()
          WHERE id=$1 AND quantity-$2>=0 AND breakage-$3>=0 AND defective-$4>=0 RETURNING id
