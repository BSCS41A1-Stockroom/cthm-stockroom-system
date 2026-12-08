SELECT events.*, rooms.name AS room_name
         FROM calendar_events events
         LEFT JOIN laboratory_rooms rooms ON rooms.id = events.room_id
         LEFT JOIN borrow_requests request ON request.id=events.borrow_request_id
        WHERE ($1::boolean=false OR (events.room_id IS NULL AND events.borrow_request_id IS NULL)
          OR rooms.department_id=$2::bigint OR request.department_id=$2::bigint)
        ORDER BY events.event_date, events.start_time NULLS FIRST, events.id
