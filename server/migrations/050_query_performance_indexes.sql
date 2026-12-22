begin;

-- Indexes chosen from the 2026-12-22 SQL benchmarks (research/sql-optimization/README.md).
-- Each one serves a lookup the app already runs; none changes any query result.

-- "Items of this request" (borrowing list, receipts, archives, cancel/return/reschedule).
-- The only existing index starts with inventory_id, so these lookups read the whole table.
create index if not exists borrow_request_items_request_inventory_idx
  on public.borrow_request_items(request_id, inventory_id);

-- Latest return signature of a request (borrowing list, document archive, authorized
-- document download). Existing partial indexes cover only release rows and return_id.
create index if not exists borrowing_transaction_signatures_request_type_signed_idx
  on public.borrowing_transaction_signatures(request_id, transaction_type, signed_at desc, id desc);

-- Staff and department-head borrowing list: department filter in created_at order.
create index if not exists borrow_requests_department_created_idx
  on public.borrow_requests(department_id, created_at desc, id desc);

-- Audit Trail filtered by action, newest first (page and total count).
create index if not exists audit_logs_action_created_idx
  on public.audit_logs(action, created_at desc, id desc);

commit;
