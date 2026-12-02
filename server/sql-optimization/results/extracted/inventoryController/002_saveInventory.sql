SELECT *
        FROM public.inventory
        WHERE id = $1
        FOR UPDATE
