INSERT INTO public.notifications
          (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
         VALUES ($1, 'borrowing_due_soon', $2, $3, '/my-requests',
                 'borrowing_request', $4, $5)
         ON CONFLICT (notification_key) WHERE notification_key IS NOT NULL DO NOTHING
         RETURNING id
