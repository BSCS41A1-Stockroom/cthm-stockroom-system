SELECT
           requests.id,
           requests.student_name,
           requests.borrow_date,
           requests.status,
           COALESCE(
             string_agg(
               inventory.item_name,
               ', '
               ORDER BY inventory.item_name
             ),
             'No items'
           ) AS items
         FROM borrow_requests requests
         LEFT JOIN borrow_request_items request_items
           ON request_items.request_id = requests.id
         LEFT JOIN inventory
           ON inventory.id = request_items.inventory_id
         WHERE requests.borrow_date BETWEEN $1::date AND $2::date
           AND ($3::bigint IS NULL OR requests.department_id = $3)
         GROUP BY requests.id
         ORDER BY requests.created_at DESC, requests.id DESC
         LIMIT 5
