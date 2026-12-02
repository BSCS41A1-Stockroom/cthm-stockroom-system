INSERT INTO public.notifications
            (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
           VALUES ($1, 'borrowing_expired', 'Borrowing request expired', $2, '/my-requests', 'borrowing_request', $3, $4)
           ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING RETURNING id
