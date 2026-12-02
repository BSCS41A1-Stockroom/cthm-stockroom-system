SELECT requests.id
        FROM borrow_requests requests
        JOIN borrow_request_items items
          ON items.request_id = requests.id
        WHERE items.inventory_id = $1
          AND requests.status =
              ANY($2::text[])
          AND requests.borrow_date <= $3::date
          AND requests.return_date >= $4::date
        LIMIT 1
