WITH months AS (
           SELECT generate_series(
             date_trunc('month', $1::date),
             date_trunc('month', $2::date),
             interval '1 month'
           )::date AS month
         )
         SELECT
           to_char(months.month, 'YYYY-MM') AS month,
           COUNT(requests.id) AS borrowings,
           COUNT(requests.id) FILTER (
             WHERE requests.status = 'Approved'
           ) AS approved,
           COUNT(requests.id) FILTER (
             WHERE requests.status = 'Returned'
           ) AS returned
         FROM months
         LEFT JOIN borrow_requests requests
           ON date_trunc('month', requests.borrow_date) = months.month
          AND requests.borrow_date BETWEEN $1::date AND $2::date
          AND ($3::bigint IS NULL OR requests.department_id = $3)
         GROUP BY months.month
         ORDER BY months.month
