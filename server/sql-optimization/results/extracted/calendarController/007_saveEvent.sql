SELECT 1 FROM public.calendar_events event
          LEFT JOIN public.laboratory_rooms room ON room.id=event.room_id
          LEFT JOIN public.borrow_requests request ON request.id=event.borrow_request_id
          WHERE event.id=$1 AND ((event.room_id IS NULL AND event.borrow_request_id IS NULL)
            OR room.department_id=$2 OR request.department_id=$2)
