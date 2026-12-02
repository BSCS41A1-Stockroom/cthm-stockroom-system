INSERT INTO calendar_events
          (
            title,
            event_date,
            event_type,
            description,
            borrow_request_id
          )
         VALUES (
           $1,
           $2::date,
           'return_due',
           $3,
           $4
         )
         ON CONFLICT (
           borrow_request_id,
           event_type
         )
         WHERE
           borrow_request_id IS NOT NULL
           AND event_type IN (
             'borrowing',
             'return_due'
           )
         DO UPDATE SET
           event_date = excluded.event_date,
           updated_at = now()
