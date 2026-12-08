SELECT id, actor_user_id, actor_email, actor_name, actor_role, action,
              entity_type, entity_id, old_values, new_values, metadata, created_at,
              count(*) over()::integer AS total_count
         FROM public.audit_logs
        WHERE ($1 = '' OR action = $1)
          AND ($2 = '' OR entity_type = $2)
          AND ($3 = '' OR actor_name ILIKE '%' || $3 || '%'
               OR actor_email ILIKE '%' || $3 || '%'
               OR entity_id ILIKE '%' || $3 || '%')
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5
