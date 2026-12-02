SELECT *
             FROM public.inventory_assets
            WHERE qr_public_id = ANY($1::uuid[])
            ORDER BY id
            FOR UPDATE
