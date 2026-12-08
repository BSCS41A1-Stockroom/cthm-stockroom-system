SELECT status, COUNT(*) AS value
           FROM borrow_requests
          WHERE borrow_date BETWEEN $1::date AND $2::date
            AND ($3::bigint IS NULL OR department_id = $3)
          GROUP BY status
          ORDER BY status
