SELECT *
         FROM borrow_requests
        WHERE id = $1
        FOR UPDATE
