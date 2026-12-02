INSERT INTO public.notifications
          (recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
         SELECT profile.user_id, 'borrowing_overdue', 'Overdue borrowing detected', $1,
                '/admin/requests', 'borrowing_request', $2,
                'overdue:' || $2 || ':' || $3 || ':staff:' || profile.user_id
           FROM public.profiles profile
          WHERE profile.role IN ('professor', 'admin') AND profile.is_active = true
         ON CONFLICT (notification_key) WHERE notification_key is not null DO NOTHING
         RETURNING id
