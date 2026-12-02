SELECT inventory_id, SUM(good_quantity + damaged_quantity + missing_quantity)::integer AS accounted
         FROM borrowing_return_items WHERE request_id = $1 GROUP BY inventory_id
