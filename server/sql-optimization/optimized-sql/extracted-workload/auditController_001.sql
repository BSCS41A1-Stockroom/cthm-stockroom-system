WITH total AS MATERIALIZED (
  SELECT count(*)::integer AS total_count
    FROM public.audit_logs
   WHERE ($1 = '' OR action = $1)
     AND ($2 = '' OR entity_type = $2)
     AND ($3 = '' OR actor_name ILIKE '%' || $3 || '%'
          OR actor_email ILIKE '%' || $3 || '%'
          OR entity_id ILIKE '%' || $3 || '%')
), page AS MATERIALIZED (
  SELECT id, created_at
    FROM public.audit_logs
   WHERE ($1 = '' OR action = $1)
     AND ($2 = '' OR entity_type = $2)
     AND ($3 = '' OR actor_name ILIKE '%' || $3 || '%'
          OR actor_email ILIKE '%' || $3 || '%'
          OR entity_id ILIKE '%' || $3 || '%')
   ORDER BY created_at DESC, id DESC
   LIMIT $4 OFFSET $5
)
SELECT logs.id, logs.actor_user_id, logs.actor_email, logs.actor_name, logs.actor_role,
       logs.action, logs.entity_type, logs.entity_id, logs.old_values, logs.new_values,
       logs.metadata, logs.created_at, total.total_count
  FROM page
  JOIN public.audit_logs logs ON logs.id=page.id
 CROSS JOIN total
 ORDER BY page.created_at DESC, page.id DESC
