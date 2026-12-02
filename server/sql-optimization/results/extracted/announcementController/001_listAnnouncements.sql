SELECT id, title, description, published_at FROM announcements
        WHERE is_active = true AND published_at <= now()
        ORDER BY published_at DESC, id DESC LIMIT 10
