DELETE FROM calendar_events event
        WHERE event.id=$1 AND event.borrow_request_id IS NULL
          AND ($2::boolean=false OR event.room_id IS NULL OR EXISTS (
            SELECT 1 FROM laboratory_rooms room WHERE room.id=event.room_id AND room.department_id=$3::bigint
          ))
      RETURNING *
