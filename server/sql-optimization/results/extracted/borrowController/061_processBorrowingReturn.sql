DELETE FROM calendar_events WHERE borrow_request_id = $1 AND event_type = 'return_due'
