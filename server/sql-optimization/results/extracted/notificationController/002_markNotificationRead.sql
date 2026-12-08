UPDATE public.notifications SET read_at = coalesce(read_at, now())
        WHERE id = $1 AND recipient_user_id = $2 RETURNING id, read_at
