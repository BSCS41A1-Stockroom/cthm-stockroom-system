WITH page_requests AS MATERIALIZED (
  SELECT id, student_name, borrow_date, status, created_at
    FROM public.borrow_requests
   WHERE borrow_date BETWEEN $1::date AND $2::date
     AND ($3::bigint IS NULL OR department_id = $3)
   ORDER BY created_at DESC, id DESC
   LIMIT 5
), items_by_request AS (
  SELECT page.id AS request_id,
         string_agg(inventory.item_name, ', ' ORDER BY inventory.item_name) AS items
    FROM page_requests page
    JOIN public.borrow_request_items request_items
      ON request_items.request_id = page.id
    LEFT JOIN public.inventory inventory
      ON inventory.id = request_items.inventory_id
   GROUP BY page.id
)
SELECT requests.id,
       requests.student_name,
       requests.borrow_date,
       requests.status,
       COALESCE(items_by_request.items, 'No items') AS items
  FROM page_requests requests
  LEFT JOIN items_by_request ON items_by_request.request_id = requests.id
 ORDER BY requests.created_at DESC, requests.id DESC
