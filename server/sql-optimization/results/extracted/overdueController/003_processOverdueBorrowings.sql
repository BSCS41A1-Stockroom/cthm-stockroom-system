INSERT INTO public.notifications
            (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
           VALUES ($1, 'borrowing_overdue', 'Borrowing return overdue', $2,
                   '/my-requests', 'borrowing_request', $3, $4)
           ON CONFLICT (notification_key) WHERE notification_key is not null DO NOTHING
           RETURNING id
