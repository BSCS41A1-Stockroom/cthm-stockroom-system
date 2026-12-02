SELECT id, room_id, event_date, start_time, end_time
       FROM calendar_events
      WHERE room_id = $1
        AND event_date = $2::date
        AND start_time IS NOT NULL
        AND end_time IS NOT NULL
        AND ($3::bigint IS NULL OR id <> $3::bigint)
      FOR UPDATE
