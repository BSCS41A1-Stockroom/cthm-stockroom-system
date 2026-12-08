SELECT id, user_id, assigned_professor_user_id, status, borrow_date,return_date,start_time,end_time FROM public.borrow_requests
        WHERE status IN ('Pending','Validated','Approved','Borrowed')
          AND (department_id=$1::bigint OR $1::bigint IS NULL)
          AND borrow_date <= $3::date AND return_date >= $2::date
