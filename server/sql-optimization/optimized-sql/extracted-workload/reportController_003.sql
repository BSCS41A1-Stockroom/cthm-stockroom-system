WITH months AS (
  SELECT generate_series(
    date_trunc('month', $1::date),
    date_trunc('month', $2::date),
    interval '1 month'
  )::date AS month
), monthly_stats AS (
  SELECT
    date_trunc('month', requests.borrow_date)::date AS month,
    COUNT(requests.id) AS borrowings,
    COUNT(requests.id) FILTER (
      WHERE requests.status = 'Approved'
    ) AS approved,
    COUNT(requests.id) FILTER (
      WHERE requests.status = 'Returned'
    ) AS returned
  FROM public.borrow_requests requests
  WHERE requests.borrow_date BETWEEN $1::date AND $2::date
    AND ($3::bigint IS NULL OR requests.department_id = $3)
  GROUP BY date_trunc('month', requests.borrow_date)::date
)
SELECT
  to_char(months.month, 'YYYY-MM') AS month,
  COALESCE(monthly_stats.borrowings, 0) AS borrowings,
  COALESCE(monthly_stats.approved, 0) AS approved,
  COALESCE(monthly_stats.returned, 0) AS returned
FROM months
LEFT JOIN monthly_stats ON monthly_stats.month = months.month
ORDER BY months.month
