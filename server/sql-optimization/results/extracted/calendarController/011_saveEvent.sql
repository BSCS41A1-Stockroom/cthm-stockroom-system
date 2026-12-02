INSERT INTO calendar_events
          (title, event_date, start_time, end_time, event_type, description, room_id)
         VALUES ($1, $2::date, $3::time, $4::time, $5, $6, $7)
         RETURNING *
