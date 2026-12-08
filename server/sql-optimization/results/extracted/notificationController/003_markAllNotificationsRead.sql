UPDATE public.notifications SET read_at = now()
        WHERE recipient_user_id = $1 AND read_at IS NULL RETURNING id
