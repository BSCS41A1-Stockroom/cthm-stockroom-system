WITH page AS MATERIALIZED (
  SELECT id, type, title, message, related_path, entity_type, entity_id,
         read_at, created_at
  FROM public.notifications
  WHERE recipient_user_id = $1
  ORDER BY created_at DESC, id DESC
  LIMIT 30
), unread AS MATERIALIZED (
  SELECT COUNT(*)::integer AS unread_count
  FROM public.notifications
  WHERE recipient_user_id = $1
    AND read_at IS NULL
)
SELECT page.id, page.type, page.title, page.message, page.related_path,
       page.entity_type, page.entity_id, page.read_at, page.created_at,
       unread.unread_count
FROM page
CROSS JOIN unread
ORDER BY page.created_at DESC, page.id DESC
