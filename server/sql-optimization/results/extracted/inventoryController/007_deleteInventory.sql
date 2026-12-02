SELECT 1
      FROM public.borrow_request_items
      WHERE inventory_id = $1
      LIMIT 1
