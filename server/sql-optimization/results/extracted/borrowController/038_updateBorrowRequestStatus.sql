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
           (now() AT TIME ZONE 'Asia/Manila')::date,
           'borrowing',
           $2,
           $3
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
           title = excluded.title,
           event_date = excluded.event_date,
           description = excluded.description,
           updated_at = now()
