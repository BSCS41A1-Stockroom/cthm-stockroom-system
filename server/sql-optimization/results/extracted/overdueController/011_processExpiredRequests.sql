SELECT id, user_id, status FROM public.borrow_requests
        WHERE status IN ('Pending','Validated','Approved')
          AND borrow_date < (now() AT TIME ZONE 'Asia/Manila')::date
        ORDER BY id FOR UPDATE
