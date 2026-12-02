SELECT
           inventory.id,
           inventory.item_name,
           COALESCE(SUM(items.quantity), 0) AS borrowed
         FROM borrow_request_items items
         JOIN borrow_requests requests
           ON requests.id = items.request_id
         JOIN inventory
           ON inventory.id = items.inventory_id
         WHERE requests.borrow_date BETWEEN $1::date AND $2::date
           AND ($3::bigint IS NULL OR requests.department_id = $3)
           AND requests.status IN ('Borrowed', 'Returned')
         GROUP BY inventory.id, inventory.item_name
         ORDER BY borrowed DESC, inventory.item_name
         LIMIT 10
