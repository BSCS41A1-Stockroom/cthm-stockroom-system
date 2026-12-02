SELECT request.id, request.user_id, due.event_date::text AS due_date,
              (due.event_date - (now() AT TIME ZONE 'Asia/Manila')::date)::integer AS days_remaining,
              outstanding.units_outstanding
         FROM public.borrow_requests request
         JOIN public.calendar_events due
           ON due.borrow_request_id = request.id AND due.event_type = 'return_due'
         JOIN LATERAL (
           SELECT COALESCE(SUM(items.quantity - COALESCE(returned.accounted, 0)), 0)::integer AS units_outstanding
             FROM public.borrow_request_items items
             LEFT JOIN (
               SELECT request_id, inventory_id,
                      SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted
                 FROM public.borrowing_return_items
                GROUP BY request_id, inventory_id
             ) returned ON returned.request_id = items.request_id
                       AND returned.inventory_id = items.inventory_id
            WHERE items.request_id = request.id
         ) outstanding ON true
        WHERE request.status = 'Borrowed'
          AND request.user_id IS NOT NULL
          AND due.event_date BETWEEN (now() AT TIME ZONE 'Asia/Manila')::date
                                 AND (now() AT TIME ZONE 'Asia/Manila')::date + 3
          AND outstanding.units_outstanding > 0
        ORDER BY request.id
        FOR UPDATE OF request
