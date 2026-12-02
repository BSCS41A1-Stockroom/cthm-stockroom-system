SELECT id, type, title, message, related_path, entity_type, entity_id, read_at, created_at,
              count(*) filter (where read_at is null) over()::integer AS unread_count
         FROM public.notifications WHERE recipient_user_id = $1
        ORDER BY created_at DESC, id DESC LIMIT 30
