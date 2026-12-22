begin;

-- Indexes chosen from the 2026-12-22 report-summary benchmark (research/sql-optimization/README.md).
-- Each serves a lookup the reports summary already runs; none changes any query result.

-- "Returned today" on the dashboard: return records created since Manila midnight.
-- Without it the summary scans every return record on every dashboard load.
create index if not exists borrowing_return_items_created_idx
  on public.borrowing_return_items(created_at);

-- "Recent requests" for the admin: newest 5 requests in the report range, newest first.
-- (Staff use borrow_requests_department_created_idx from migration 050.)
create index if not exists borrow_requests_created_idx
  on public.borrow_requests(created_at desc, id desc);

commit;
