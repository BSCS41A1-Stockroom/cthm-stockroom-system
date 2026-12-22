begin;

-- Candidate index from the 2026-12-22 round 4 calendar-event benchmark
-- (research/sql-optimization/README.md). It matches the feed's ORDER BY exactly, so a date
-- window can be read in display order without a sort. It changes no query result.
create index if not exists calendar_events_date_order_idx
  on public.calendar_events(event_date, start_time nulls first, id);

commit;
