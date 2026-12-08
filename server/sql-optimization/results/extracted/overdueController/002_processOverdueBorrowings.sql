SELECT request.id, request.user_id, request.student_name,
              request.return_date::text AS return_date,
              request.overdue_detected_at,
              ((now() AT TIME ZONE 'Asia/Manila')::date - request.return_date)::integer AS days_overdue,
              (now() AT TIME ZONE 'Asia/Manila')::date::text AS notification_date
         FROM public.borrow_requests request
        WHERE request.status = 'Borrowed'
          AND request.return_date < (now() AT TIME ZONE 'Asia/Manila')::date
        ORDER BY request.id
        FOR UPDATE
