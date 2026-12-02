INSERT INTO calendar_events
        (title, event_date, event_type, description, borrow_request_id, borrowing_return_id)
       VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2, $3, $4, $5)
