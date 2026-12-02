DELETE FROM calendar_events
          WHERE borrow_request_id = $1
