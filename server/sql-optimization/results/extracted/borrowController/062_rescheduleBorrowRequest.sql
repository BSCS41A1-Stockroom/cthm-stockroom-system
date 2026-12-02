SELECT br.*, COALESCE(json_agg(json_build_object('inventoryId', item.inventory_id, 'quantity', item.quantity)
        ORDER BY item.inventory_id) FILTER (WHERE item.inventory_id IS NOT NULL), '[]'::json) AS items
         FROM public.borrow_requests br LEFT JOIN public.borrow_request_items item ON item.request_id=br.id
        WHERE br.id=$1 AND br.user_id=$2 GROUP BY br.id
