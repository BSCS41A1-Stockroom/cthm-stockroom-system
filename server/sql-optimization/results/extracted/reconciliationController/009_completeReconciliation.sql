SELECT * FROM public.inventory WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE
