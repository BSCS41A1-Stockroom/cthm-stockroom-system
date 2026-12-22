"use strict";
// Synthetic, permanent-table copy of the tables read by the 2026-12-22 query experiments
// (borrowing list, notifications, audit log, return-deadline reminders) and the 2026-12-22
// report-summary experiment, and the 2026-12-22 calendar-event feed. Only the columns those queries read are created
// (calendar_events has all of its live columns, because the feed returns events.*). "current" indexes are the ones the live database had on
// 2026-12-22 (read from pg_indexes); "proposed" adds migrations/050_query_performance_indexes.sql.
const fs = require('node:fs');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {checkedSchema} = require('./permanentCommitmentSupport');

const tables = ['academic_departments','academic_sections','profiles','inventory','inventory_assets',
  'borrow_requests','borrow_request_items','borrowing_return_items','borrowing_transaction_signatures',
  'borrow_request_authorizations','borrow_request_custodian_authorizations','borrowing_asset_assignments',
  'calendar_closures','calendar_events','notifications','audit_logs',
  'laboratory_rooms','transaction_receipts','asset_maintenance_records'];

const schemaSql = `
CREATE TABLE academic_departments (id bigint PRIMARY KEY, code text NOT NULL, name text NOT NULL);
CREATE TABLE academic_sections (id bigint PRIMARY KEY, name text NOT NULL);
CREATE TABLE profiles (user_id uuid PRIMARY KEY, full_name text NOT NULL, role text NOT NULL, department_id bigint,
  is_active boolean NOT NULL DEFAULT true);
CREATE TABLE inventory (id bigint PRIMARY KEY, item_name text NOT NULL, tracking_type text NOT NULL, quantity integer NOT NULL, room_id bigint,
  additional_qty integer, replaces integer, missing integer, breakage integer, defective integer, total_loss integer,
  reserved_quantity integer, borrowed_quantity integer);
CREATE TABLE inventory_assets (id bigint PRIMARY KEY, inventory_id bigint NOT NULL, asset_number text NOT NULL,
  serial_number text, status text NOT NULL, condition text NOT NULL, inspection_interval_days integer, next_inspection_date date);
CREATE TABLE laboratory_rooms (id bigint PRIMARY KEY, name text NOT NULL, department_id bigint, is_active boolean NOT NULL);
CREATE TABLE transaction_receipts (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, receipt_type text NOT NULL,
  request_id bigint NOT NULL, return_id bigint, created_at timestamptz NOT NULL);
CREATE TABLE asset_maintenance_records (id bigint PRIMARY KEY, asset_id bigint NOT NULL, inventory_id bigint NOT NULL,
  status text NOT NULL, due_date date, cost numeric, opened_at timestamptz NOT NULL);
CREATE TABLE borrow_requests (id bigint PRIMARY KEY, student_name text, student_id text, user_id uuid, status text NOT NULL,
  borrow_date date NOT NULL, return_date date NOT NULL, start_time time, end_time time, purpose text,
  created_at timestamptz NOT NULL, actual_returned_at timestamptz, replaces_request_id bigint,
  cancelled_by uuid, cancelled_at timestamptz, cancellation_reason text, cancellation_type text,
  department_id bigint, section_id bigint, assigned_professor_user_id uuid);
CREATE TABLE borrow_request_items (id bigint GENERATED ALWAYS AS IDENTITY, request_id bigint NOT NULL,
  inventory_id bigint NOT NULL, quantity integer NOT NULL);
CREATE TABLE borrowing_return_items (id bigint GENERATED ALWAYS AS IDENTITY, return_id bigint NOT NULL,
  request_id bigint NOT NULL, inventory_id bigint NOT NULL, good_quantity integer NOT NULL,
  damaged_quantity integer NOT NULL, missing_quantity integer NOT NULL, created_at timestamptz NOT NULL);
CREATE TABLE borrowing_transaction_signatures (id bigint GENERATED ALWAYS AS IDENTITY, request_id bigint NOT NULL,
  transaction_type text NOT NULL, return_id bigint, staff_name text NOT NULL, signed_at timestamptz NOT NULL);
CREATE TABLE borrow_request_authorizations (request_id bigint NOT NULL, status text NOT NULL, review_token text NOT NULL,
  professor_name text, authorized_at timestamptz, created_at timestamptz NOT NULL);
CREATE TABLE borrow_request_custodian_authorizations (request_id bigint NOT NULL, verified_name text, verified_at timestamptz,
  approved_name text, approved_at timestamptz, updated_at timestamptz NOT NULL);
CREATE TABLE borrowing_asset_assignments (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, request_id bigint NOT NULL,
  inventory_id bigint NOT NULL, asset_id bigint NOT NULL, returned_at timestamptz, return_condition text);
CREATE TABLE calendar_closures (id bigint PRIMARY KEY, title text NOT NULL, is_active boolean NOT NULL, department_id bigint,
  start_date date NOT NULL, end_date date NOT NULL, start_time time, end_time time);
CREATE TABLE calendar_events (id bigint GENERATED ALWAYS AS IDENTITY, title text NOT NULL, event_date date NOT NULL,
  start_time time, end_time time, event_type text NOT NULL, description text, room_id bigint, borrow_request_id bigint,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, borrowing_return_id bigint);
CREATE TABLE notifications (id bigint GENERATED ALWAYS AS IDENTITY, recipient_user_id uuid NOT NULL, type text NOT NULL,
  title text NOT NULL, message text NOT NULL, related_path text, entity_type text, entity_id text,
  read_at timestamptz, created_at timestamptz NOT NULL, notification_key text);
CREATE TABLE audit_logs (id bigint GENERATED ALWAYS AS IDENTITY, actor_user_id uuid, actor_email text, actor_name text,
  actor_role text, action text NOT NULL, entity_type text NOT NULL, entity_id text, old_values jsonb, new_values jsonb,
  metadata jsonb NOT NULL, created_at timestamptz NOT NULL);`;

// Live index set on 2026-12-22 for these tables (pg_indexes, read-only query). Partial
// unique indexes that only guard writes are kept because the planner can use them.
const currentIndexes = [
  'CREATE INDEX ON inventory(room_id)',
  'CREATE INDEX ON inventory_assets(inventory_id, status)',
  'CREATE UNIQUE INDEX ON borrow_request_items(id)',
  'CREATE INDEX ON borrow_request_items(inventory_id, request_id)',
  'CREATE INDEX ON borrow_requests(assigned_professor_user_id, created_at DESC)',
  'CREATE INDEX ON borrow_requests(cancelled_at DESC) WHERE cancelled_at IS NOT NULL',
  "CREATE INDEX ON borrow_requests(return_date, id) WHERE status = 'Borrowed'",
  'CREATE INDEX ON borrow_requests(status, borrow_date, return_date)',
  "CREATE INDEX ON borrow_requests(user_id, status, id) WHERE status IN ('Pending','Validated','Approved','Borrowed')",
  'CREATE INDEX ON borrow_requests(user_id, created_at DESC)',
  'CREATE UNIQUE INDEX ON borrow_requests(replaces_request_id) WHERE replaces_request_id IS NOT NULL',
  'CREATE UNIQUE INDEX ON borrowing_return_items(id)',
  'CREATE INDEX ON borrowing_return_items(inventory_id, request_id)',
  'CREATE INDEX ON borrowing_return_items(request_id, inventory_id)',
  'CREATE UNIQUE INDEX ON borrowing_return_items(return_id, inventory_id)',
  'CREATE UNIQUE INDEX ON borrowing_transaction_signatures(id)',
  "CREATE UNIQUE INDEX ON borrowing_transaction_signatures(request_id) WHERE transaction_type = 'release'",
  "CREATE UNIQUE INDEX ON borrowing_transaction_signatures(return_id) WHERE transaction_type = 'return'",
  'CREATE INDEX ON borrow_request_authorizations(status, created_at)',
  'CREATE UNIQUE INDEX ON borrow_request_authorizations(request_id)',
  'CREATE UNIQUE INDEX ON borrow_request_authorizations(review_token)',
  'CREATE INDEX ON borrow_request_custodian_authorizations(verified_at, approved_at, updated_at)',
  'CREATE UNIQUE INDEX ON borrow_request_custodian_authorizations(request_id)',
  'CREATE INDEX ON borrowing_asset_assignments(request_id, inventory_id)',
  'CREATE INDEX ON calendar_closures(start_date, end_date, department_id) WHERE is_active = true',
  'CREATE UNIQUE INDEX ON calendar_events(id)',
  'CREATE INDEX ON calendar_events(event_date)',
  'CREATE INDEX ON calendar_events(room_id, event_date, start_time, end_time)',
  "CREATE UNIQUE INDEX ON calendar_events(borrow_request_id, event_type) WHERE borrow_request_id IS NOT NULL AND event_type IN ('borrowing','return_due')",
  'CREATE UNIQUE INDEX ON calendar_events(borrowing_return_id) WHERE borrowing_return_id IS NOT NULL',
  'CREATE UNIQUE INDEX ON notifications(id)',
  'CREATE INDEX ON notifications(recipient_user_id, created_at DESC, id DESC)',
  'CREATE INDEX ON notifications(recipient_user_id, created_at DESC) WHERE read_at IS NULL',
  'CREATE UNIQUE INDEX ON notifications(notification_key) WHERE notification_key IS NOT NULL',
  'CREATE UNIQUE INDEX ON audit_logs(id)',
  'CREATE INDEX ON audit_logs(actor_user_id, created_at DESC)',
  'CREATE INDEX ON audit_logs(created_at DESC, id DESC)',
  'CREATE INDEX ON audit_logs(entity_type, entity_id)',
  // Added 2026-12-22 for the report summary (live pg_indexes, read-only query).
  "CREATE INDEX ON inventory_assets(next_inspection_date) WHERE status = 'available' AND next_inspection_date IS NOT NULL",
  'CREATE INDEX ON laboratory_rooms(department_id, is_active, name)',
  'CREATE INDEX ON transaction_receipts(request_id, created_at)',
  "CREATE UNIQUE INDEX ON transaction_receipts(request_id) WHERE receipt_type = 'claim'",
  'CREATE UNIQUE INDEX ON transaction_receipts(return_id) WHERE return_id IS NOT NULL',
  'CREATE INDEX ON asset_maintenance_records(inventory_id, opened_at DESC)',
  "CREATE INDEX ON asset_maintenance_records(due_date) WHERE status IN ('under_inspection','under_repair')",
  "CREATE UNIQUE INDEX ON asset_maintenance_records(asset_id) WHERE status IN ('under_inspection','under_repair')",
];

// The proposed indexes are read from the migrations themselves, so the benchmark measures
// exactly what would be deployed (statements with "public." are re-pointed at the schema).
// Migrations 051 (report summary) and 052 (calendar events) are included once they exist.
const migrationFiles = ['050_query_performance_indexes.sql', '051_report_summary_indexes.sql', '052_calendar_event_order_index.sql']
  .map(name => path.join(__dirname, '../migrations', name));
const migrationFile = migrationFiles[0];
function proposedIndexes() {
  const statements = [];
  for (const file of migrationFiles) {
    if (file !== migrationFile && !fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8').replace(/--.*$/gm, '');
    const found = text.split(';').map(s => s.trim()).filter(s => /^create index/i.test(s));
    if (found.length === 0) throw new Error('No CREATE INDEX statements in ' + path.basename(file));
    statements.push(...found);
  }
  return statements;
}

const userId = (kind, k) => `md5('${kind}-'||(${k}))::uuid`;
const hash = (expr, salt) => `('x'||substr(md5((${expr})::text||':${salt}'),1,8))::bit(32)::bigint`;

// Deterministic data; $1 = number of borrow requests, $2 = anchor date (Manila "today").
// Status mix and per-table ratios are documented in the report (section 2.2).
const dataSql = [
`INSERT INTO academic_departments SELECT d, 'D'||d, 'Department '||d FROM generate_series(1,8) d`,
`INSERT INTO academic_sections SELECT s, 'Section '||s FROM generate_series(1,40) s`,
`INSERT INTO profiles
  SELECT ${userId('student','k')}, 'Student '||k, 'student', 1+k%8, k%25<>24 FROM generate_series(0, greatest(20,$1::int/5)-1) k
  UNION ALL SELECT ${userId('professor','k')}, 'Professor '||k, 'professor', 1+k%8, k<>39 FROM generate_series(0,39) k
  UNION ALL SELECT ${userId('staff','k')}, 'Staff '||k, 'staff', 1+k%8, k<>7 FROM generate_series(0,7) k
  UNION ALL SELECT ${userId('admin','k')}, 'Admin '||k, 'admin', NULL, true FROM generate_series(0,1) k`,
// Stock adjustment columns feed the report's available-units total; some are NULL on purpose.
`INSERT INTO inventory SELECT i, 'Item '||lpad(i::text,3,'0'), CASE WHEN i%10=0 THEN 'serialized' ELSE 'bulk' END, 50, 1+i%12,
  i%4, i%3, CASE WHEN i%17=0 THEN NULL ELSE i%2 END, (i%5=0)::int, (i%7=0)::int, 0, i%6, i%9
  FROM generate_series(1,200) i`,
// Every third asset has a 90-day inspection schedule, half of them already due.
`INSERT INTO inventory_assets SELECT i*100+k, i, 'A-'||lpad(i::text,3,'0')||'-'||lpad(k::text,2,'0'), 'SN'||(i*100+k),
  'available', 'good', CASE WHEN k%3=0 THEN 90 END, CASE WHEN k%3=0 THEN $2::date - 20 + ((i+k)%40) END
  FROM generate_series(10,200,10) i CROSS JOIN generate_series(0,29) k WHERE $1::int > 0`,
`INSERT INTO laboratory_rooms SELECT r, 'Room '||r, CASE WHEN r=12 THEN NULL ELSE 1+r%8 END, r%5<>0 FROM generate_series(1,12) r`,
// Status by h2: 45% Returned, 10% Borrowed, 8% Approved, 8% Pending, 5% Validated, 8% Rejected, 7% Cancelled, 9% Expired.
`INSERT INTO borrow_requests
 SELECT g, 'Student '||s, 'S'||lpad(s::text,6,'0'), ${userId('student','s')}, status, bd,
   CASE WHEN status='Borrowed' THEN bd + (h1%7)::int ELSE bd + (h1%4)::int END,
   CASE WHEN h3%2=0 THEN time '09:00' END, CASE WHEN h3%2=0 THEN time '11:00' END,
   'Laboratory activity '||(g%50), created,
   CASE WHEN status='Returned' THEN (bd + (h1%4)::int)::timestamp + interval '15 hours' END, NULL,
   CASE WHEN status='Cancelled' THEN ${userId('admin','0')} END,
   CASE WHEN status='Cancelled' THEN created + interval '1 day' END,
   CASE WHEN status='Cancelled' THEN 'Laboratory schedule changed' END,
   CASE WHEN status='Cancelled' THEN 'cancellation' END,
   1+h1%8, 1+h2%40, CASE WHEN h3%20=0 THEN NULL ELSE ${userId('professor','h3%40')} END
 FROM (
   SELECT g, h1, h2, h3, (h1 % greatest(20,$1::int/5)) AS s,
     ($2::date - 400)::timestamp + (g::float8 * 400 * 86400 / $1::int) * interval '1 second' AS created,
     CASE WHEN h2%100<45 THEN 'Returned' WHEN h2%100<55 THEN 'Borrowed' WHEN h2%100<63 THEN 'Approved'
          WHEN h2%100<71 THEN 'Pending' WHEN h2%100<76 THEN 'Validated' WHEN h2%100<84 THEN 'Rejected'
          WHEN h2%100<91 THEN 'Cancelled' ELSE 'Expired' END AS status,
     CASE WHEN h2%100 BETWEEN 45 AND 54 THEN $2::date - (h3%10)::int
          WHEN h2%100 BETWEEN 55 AND 75 THEN $2::date + (h3%30)::int
          ELSE (($2::date - 400)::timestamp + (g::float8 * 400 * 86400 / $1::int) * interval '1 second')::date + (h3%14)::int END AS bd
   FROM (SELECT g, ${hash('g','h1')} h1, ${hash('g','h2')} h2, ${hash('g','h3')} h3 FROM generate_series(1,$1::int) g) x
 ) y`,
// 1-3 distinct items per request; every 997th request has no items, every 1009th has an
// item whose inventory row does not exist (both kept by the original LEFT JOINs).
`INSERT INTO borrow_request_items(request_id, inventory_id, quantity)
 SELECT r.id, CASE WHEN r.id%1009=0 AND slot=0 THEN 9999 ELSE 1+((h+slot*37)%200) END, 1+((h/(slot+1))%5)::int
   FROM (SELECT id, ${hash('id','items')} h FROM borrow_requests WHERE id%997<>0) r
   CROSS JOIN LATERAL generate_series(0, (r.h%3)::int) slot`,
// Returned: one return batch per item that accounts for every unit; half of the Borrowed
// requests have one partial batch (1 unit) per item.
`INSERT INTO borrowing_return_items(return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, created_at)
 SELECT r.id*10+1, r.id, i.inventory_id,
   CASE WHEN r.status='Returned' THEN i.quantity - CASE WHEN r.id%3=0 AND i.quantity>1 THEN 1 ELSE 0 END ELSE 1 END,
   CASE WHEN r.status='Returned' AND r.id%3=0 AND i.quantity>1 THEN 1 ELSE 0 END, 0,
   -- every 53rd batch at exactly Manila midnight, the next one 1 microsecond before it
   -- (tests the report's date boundaries)
   CASE WHEN r.id%53=0 THEN r.return_date::timestamp AT TIME ZONE 'Asia/Manila'
        WHEN r.id%53=1 THEN (r.return_date::timestamp AT TIME ZONE 'Asia/Manila') - interval '1 microsecond'
        ELSE r.return_date::timestamp + interval '14 hours' END
 FROM borrow_requests r JOIN borrow_request_items i ON i.request_id=r.id
 WHERE r.status='Returned' OR (r.status='Borrowed' AND r.id%2=0)`,
// One release signature per released request; one return signature per return batch.
// Every 7th returned request has a second return signature with the same signed_at, so
// "ORDER BY signed_at DESC, id DESC" must break the tie by id.
`INSERT INTO borrowing_transaction_signatures(request_id, transaction_type, return_id, staff_name, signed_at)
 SELECT id, 'release', NULL, 'Staff '||(id%8), borrow_date::timestamp + interval '8 hours'
   FROM borrow_requests WHERE status IN ('Borrowed','Returned')
 UNION ALL
 SELECT id, 'return', id*10+1, 'Staff '||(id%8), return_date::timestamp + interval '14 hours'
   FROM borrow_requests WHERE status='Returned' OR (status='Borrowed' AND id%2=0)
 UNION ALL
 SELECT id, 'return', id*10+2, 'Staff tie '||(id%8), return_date::timestamp + interval '14 hours'
   FROM borrow_requests WHERE status='Returned' AND id%7=0`,
// One claim receipt per released request and one return receipt per return batch. Every
// 50th claim is at exactly Manila midnight of the borrow date, the next 1 microsecond before.
`INSERT INTO transaction_receipts(receipt_type, request_id, return_id, created_at)
 SELECT 'claim', id, NULL,
   CASE WHEN id%50=0 THEN borrow_date::timestamp AT TIME ZONE 'Asia/Manila'
        WHEN id%50=1 THEN (borrow_date::timestamp AT TIME ZONE 'Asia/Manila') - interval '1 microsecond'
        ELSE borrow_date::timestamp + interval '8 hours' END
   FROM borrow_requests WHERE status IN ('Borrowed','Returned')
 UNION ALL
 SELECT 'return', request_id, return_id, min(created_at) FROM borrowing_return_items GROUP BY request_id, return_id`,
// One maintenance record per 20 requests over the 400 days; the first 600 include open
// cases (one per asset at most); some costs are NULL; every 40th opens at Manila midnight.
`INSERT INTO asset_maintenance_records
 SELECT m, i*100+k, i,
   CASE WHEN m<=600 AND m%10=0 THEN 'under_repair' WHEN m<=600 AND m%10=1 THEN 'under_inspection' ELSE 'completed' END,
   opened::date + 14, CASE WHEN m%13=0 THEN NULL ELSE (m%7)*125.50 END,
   CASE WHEN m%40=0 THEN opened::date::timestamp AT TIME ZONE 'Asia/Manila' ELSE opened END
 FROM (SELECT m, 10*(1+((m-1)%600)/30) AS i, (m-1)%30 AS k,
         ($2::date - 400)::timestamp + (m::float8 * 400 * 86400 / greatest(10,$1::int/20)) * interval '1 second' AS opened
         FROM generate_series(1, greatest(10,$1::int/20)) m) x`,
`INSERT INTO borrow_request_authorizations
 SELECT id, CASE WHEN status='Rejected' THEN 'rejected' ELSE 'authorized' END, md5('token-'||id),
   'Professor '||(id%40), created_at + interval '2 hours', created_at
   FROM borrow_requests WHERE status<>'Pending'`,
`INSERT INTO borrow_request_custodian_authorizations
 SELECT id, 'Custodian '||(id%3), created_at + interval '3 hours', 'Head '||(id%2), created_at + interval '4 hours', created_at + interval '4 hours'
   FROM borrow_requests WHERE status IN ('Approved','Borrowed','Returned')`,
`INSERT INTO borrowing_asset_assignments(request_id, inventory_id, asset_id, returned_at, return_condition)
 SELECT r.id, i.inventory_id, i.inventory_id*100 + (r.id%30),
   CASE WHEN r.status='Returned' THEN r.actual_returned_at END, CASE WHEN r.status='Returned' THEN 'good' END
 FROM borrow_requests r JOIN borrow_request_items i ON i.request_id=r.id
 WHERE r.status IN ('Borrowed','Returned') AND i.inventory_id%10=0 AND i.inventory_id<=200`,
`INSERT INTO calendar_closures SELECT * FROM (VALUES
 (1,'Semester break',true,NULL,$2::date-200,$2::date-190,NULL,NULL),
 (2,'Department 3 inventory count',true,3,$2::date-30,$2::date-28,'13:00','17:00'),
 (3,'Typhoon suspension',true,NULL,$2::date+5,$2::date+6,NULL,NULL),
 (4,'Cancelled closure',false,NULL,$2::date-100,$2::date+100,NULL,NULL),
 (5,'Department 5 audit',true,5,$2::date+10,$2::date+12,'08:00','12:00'),
 (6,'Holiday',true,NULL,$2::date-60,$2::date-60,NULL::time,NULL::time)) v WHERE $1::int > 0`,
// Calendar events as the app keeps them (2026-12-22: all of the live table's columns, and the
// history). Approval adds a borrowing and a return-due event; every return batch adds an event;
// a complete return deletes only the return-due event; cancelled, rejected and expired requests
// lose theirs. Plus room activities (one per 8 requests, from 400 days back to 60 days ahead)
// and 14 holidays. The return-due rows are the same as before this change.
`INSERT INTO calendar_events(title, event_date, start_time, end_time, event_type, description, room_id, borrow_request_id,
   created_at, updated_at, borrowing_return_id)
 SELECT 'Borrowing: '||student_name, borrow_date, start_time, end_time, 'borrowing',
   purpose||' (Return: '||return_date||')', NULL::bigint, id, created_at + interval '4 hours', created_at + interval '4 hours', NULL::bigint
   FROM borrow_requests WHERE status IN ('Approved','Borrowed','Returned')
 UNION ALL
 SELECT 'Return due: BR-'||lpad(id::text,3,'0'), return_date, NULL, NULL, 'return_due',
   'Return every borrowed item for '||purpose||'.', NULL, id, created_at + interval '4 hours', created_at + interval '4 hours', NULL
   FROM borrow_requests WHERE status IN ('Approved','Borrowed')
 UNION ALL
 SELECT CASE WHEN r.status='Returned' THEN 'Returned: BR-' ELSE 'Partial return: BR-' END||lpad(r.id::text,3,'0'),
   (b.created_at AT TIME ZONE 'Asia/Manila')::date, NULL, NULL,
   CASE WHEN r.status='Returned' THEN 'return_completed' ELSE 'return_partial' END,
   'Returned items recorded: '||b.units||' unit(s) across '||b.lines||' item line(s).', NULL, r.id, b.created_at, b.created_at, b.return_id
   FROM (SELECT request_id, return_id, min(created_at) AS created_at, count(*) AS lines,
           sum(good_quantity + damaged_quantity + missing_quantity) AS units
           FROM borrowing_return_items GROUP BY request_id, return_id) b
   JOIN borrow_requests r ON r.id=b.request_id
 UNION ALL
 SELECT 'Laboratory class '||k||': Section '||(1+k%40), ($2::date - 400) + (k*460/greatest(10,$1::int/8))::int,
   time '07:00' + (k%5) * interval '2 hours', time '09:00' + (k%5) * interval '2 hours', 'activity',
   'Scheduled laboratory session for section '||(1+k%40)||'. Bring complete uniforms and prepared ingredients.',
   1+k%12, NULL, ($2::date - 410)::timestamp + k * interval '1 hour', ($2::date - 410)::timestamp + k * interval '1 hour', NULL
   FROM generate_series(0, greatest(10,$1::int/8)-1) k
 UNION ALL
 SELECT 'Holiday '||k, ($2::date - 400) + k*33, NULL, NULL, 'holiday', 'No laboratory classes.', NULL, NULL,
   ($2::date - 410)::timestamp, ($2::date - 410)::timestamp, NULL
   FROM generate_series(0,13) k`,
// Admin 0 reads almost everything (5% unread), admin 1 never reads, students get two
// notices per request (30% unread).
`INSERT INTO notifications(recipient_user_id, type, title, message, related_path, entity_type, entity_id, read_at, created_at, notification_key)
 SELECT recipient, kind, 'Borrowing update', 'BR-'||lpad(r.id::text,6,'0')||' was updated: '||r.status||'. Open the request for details and next steps.',
   '/requests', 'borrowing_request', r.id::text,
   CASE WHEN unread THEN NULL ELSE r.created_at + interval '1 day' END, r.created_at + (n||' minutes')::interval,
   'bench:'||r.id||':'||n
 FROM borrow_requests r CROSS JOIN LATERAL (VALUES
   (0, ${userId('admin','0')}, 'borrowing_submitted', r.id%20=0),
   (1, ${userId('admin','1')}, 'borrowing_submitted', true),
   (2, r.user_id, 'borrowing_status', r.id%10<3),
   (3, r.user_id, 'borrowing_status', r.id%10<3)) v(n, recipient, kind, unread)`,
// Three audit rows per request, with old/new JSON snapshots like the app writes.
`INSERT INTO audit_logs(actor_user_id, actor_email, actor_name, actor_role, action, entity_type, entity_id, old_values, new_values, metadata, created_at)
 SELECT CASE WHEN n=0 THEN r.user_id ELSE ${userId('staff','r.id%8')} END,
   CASE WHEN n=0 THEN 's'||r.student_id||'@school.test' ELSE 'staff'||(r.id%8)||'@school.test' END,
   CASE WHEN n=0 THEN r.student_name ELSE 'Staff '||(r.id%8) END,
   CASE WHEN n=0 THEN 'student' ELSE 'staff' END,
   (ARRAY['borrowing_request_created','borrowing_request_approved','borrowing_request_released','borrowing_request_returned','inventory_updated','user_role_changed'])[1+((r.id+n*7)%6)],
   CASE WHEN (r.id+n)%5=0 THEN 'inventory' ELSE 'borrowing_request' END, r.id::text,
   CASE WHEN n=0 THEN NULL ELSE jsonb_build_object('status','Pending','borrowDate',r.borrow_date,'returnDate',r.return_date,'purpose',r.purpose,'studentName',r.student_name,'departmentId',r.department_id) END,
   jsonb_build_object('status',r.status,'borrowDate',r.borrow_date,'returnDate',r.return_date,'purpose',r.purpose,'studentName',r.student_name,'departmentId',r.department_id,'sectionId',r.section_id,'note',repeat('x',120)),
   jsonb_build_object('ip','10.0.'||(r.id%255)||'.'||(n+1),'userAgent','Mozilla/5.0 (benchmark)','requestId',md5(r.id||':'||n)),
   r.created_at + (n||' hours')::interval
 FROM borrow_requests r CROSS JOIN generate_series(0,2) n`,
];

async function createSchema(client, identifier) {
  await client.query(`CREATE SCHEMA ${identifier}`);
  await client.query(`SET search_path TO ${identifier}`);
  await client.query(schemaSql);
}
async function loadAppDataset(client, identifier, size) {
  if (!Number.isInteger(size) || size < 100 || size > 1000000) throw new TypeError('Invalid dataset size');
  const started = performance.now();
  const anchor = (await client.query("SELECT ((now() AT TIME ZONE 'Asia/Manila')::date)::text AS d")).rows[0].d;
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL search_path TO ${identifier}`);
    await client.query(`TRUNCATE ${tables.map(t => identifier + '.' + t).join(', ')} RESTART IDENTITY`);
    for (const sql of dataSql) {
      const n = (sql.match(/\$(\d)/g) || []).reduce((m, v) => Math.max(m, Number(v.slice(1))), 0);
      await client.query(sql, [size, anchor].slice(0, n));
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  const loadMs = performance.now() - started;
  await vacuum(client, identifier, tables);
  return {anchor, loadMs, counts: await counts(client, identifier)};
}
async function vacuum(client, identifier, names) {
  for (const name of names) await client.query(`VACUUM (ANALYZE) ${identifier}.${name}`);
}
async function counts(client, identifier) {
  const row = (await client.query('SELECT ' + tables.map(t => `(SELECT count(*)::int FROM ${identifier}.${t}) AS ${t}`).join(', '))).rows[0];
  return row;
}
async function dropIndexes(client, schema, identifier) {
  const names = (await client.query(`SELECT indexname FROM pg_indexes WHERE schemaname=$1
    AND indexname NOT IN (SELECT conname FROM pg_constraint WHERE connamespace=$1::regnamespace)`, [schema])).rows;
  for (const {indexname} of names) await client.query(`DROP INDEX ${identifier}."${indexname.replaceAll('"','')}"`);
}
// Row-level security as on the live database (pg_policies and pg_proc read, read-only, on
// 2026-12-22). Only these four tables are read directly by the browser. The policies are owned
// by the superuser the harness connects as, who bypasses them; RLS workloads switch to rlsRole.
// auth.uid() is Supabase's definition (JWT "sub" claim); the helpers are the live SECURITY
// DEFINER functions with the schema substituted for public.
const rlsRole = 'lmo_bench_authenticated';
const livePolicies = [
  {table: 'calendar_events', name: 'calendar_read_authenticated', using: `public.current_user_is_active() and (borrow_request_id is null
    or public.current_user_role() in ('professor', 'admin')
    or exists (select 1 from public.borrow_requests request where request.id = calendar_events.borrow_request_id and request.user_id = auth.uid()))`},
  {table: 'inventory', name: 'inventory_read_authenticated', using: `public.current_user_role() <> 'staff' or exists (select 1 from public.laboratory_rooms room
    where room.id = inventory.room_id and room.department_id = public.current_user_department_id())`},
  {table: 'laboratory_rooms', name: 'rooms_read_authenticated', using: `public.current_user_role() <> 'staff' or department_id = public.current_user_department_id()`},
  {table: 'profiles', name: 'profiles_read_self', using: `user_id = auth.uid() or public.current_user_role() = 'admin'`},
];
const policyMigrationFile = path.join(__dirname, '../migrations', '053_rls_initplan_policies.sql');
// Migration 053's CREATE POLICY statements, as written in the file. It replaces some of the
// live policies (not profiles_read_self); each must name one of them.
const policyName = (sql) => (/^create policy (\w+)/i.exec(sql) || [])[1];
function proposedPolicies() {
  const text = fs.readFileSync(policyMigrationFile, 'utf8').replace(/--.*$/gm, '');
  const found = text.split(';').map(s => s.trim()).filter(s => /^create policy/i.test(s));
  if (!found.length || found.some(s => !livePolicies.some(p => p.name === policyName(s)))) throw new Error('053 must replace live SELECT policies only');
  return found;
}
const livePolicyStatements = () => livePolicies.map(p => `create policy ${p.name} on public.${p.table} for select to authenticated using (\n  ${p.using}\n)`);
// The policies in place in each state: "proposed" = the live ones with 053's replacing them by name.
function policyStatements(state) {
  if (state === 'current') return livePolicyStatements();
  const proposed = proposedPolicies();
  return livePolicies.map((p, i) => proposed.find(s => policyName(s) === p.name) || livePolicyStatements()[i]);
}
// Re-point a policy at the benchmark schema and role.
const policyFor = (sql, identifier) => sql.replace(/\bauth\.uid\(\)/g, `${identifier}.auth_uid()`).replaceAll('public.', identifier + '.')
  .replace(/\bto authenticated\b/i, `to ${rlsRole}`);
async function setupRls(client, identifier) {
  await client.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${rlsRole}') THEN CREATE ROLE ${rlsRole} NOLOGIN; END IF; END $$`);
  await client.query(`CREATE OR REPLACE FUNCTION ${identifier}.auth_uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$`);
  const helper = (name, type, body) => `CREATE OR REPLACE FUNCTION ${identifier}.${name}() RETURNS ${type}
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '${identifier.replaceAll('"', '')}' AS $$ ${body} $$`;
  await client.query(helper('current_user_role', 'text', `select role from ${identifier}.profiles where user_id = ${identifier}.auth_uid() and is_active = true`));
  await client.query(helper('current_user_department_id', 'bigint', `select department_id from ${identifier}.profiles where user_id=${identifier}.auth_uid() and is_active=true`));
  await client.query(helper('current_user_is_active', 'boolean', `select coalesce((select is_active from ${identifier}.profiles where user_id = ${identifier}.auth_uid()), false)`));
  await client.query(`GRANT USAGE ON SCHEMA ${identifier} TO ${rlsRole}`);
  await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${identifier} TO ${rlsRole}`);
  for (const p of livePolicies) await client.query(`ALTER TABLE ${identifier}.${p.table} ENABLE ROW LEVEL SECURITY`);
}
// "current" = the live policies; "proposed" = the live policies after migration 053.
async function applyPolicyState(client, schema, identifier, state) {
  if (!['current','proposed'].includes(state)) throw new TypeError('Unknown policy state');
  await setupRls(client, identifier);
  for (const p of livePolicies) await client.query(`DROP POLICY IF EXISTS ${p.name} ON ${identifier}.${p.table}`);
  for (const sql of policyStatements(state)) await client.query(policyFor(sql, identifier));
  return (await client.query('SELECT tablename, policyname, roles::text, qual FROM pg_policies WHERE schemaname=$1 ORDER BY tablename, policyname', [schema])).rows;
}
async function applyIndexState(client, schema, identifier, state) {
  if (!['current','proposed'].includes(state)) throw new TypeError('Unknown index state');
  await client.query(`SET search_path TO ${identifier}`);
  await dropIndexes(client, schema, identifier);
  const statements = [...currentIndexes, ...(state === 'proposed' ? proposedIndexes().map(s => s.replace(/public\./g, '')) : [])];
  for (const sql of statements) await client.query(sql);
  await vacuum(client, identifier, tables);
  return (await client.query('SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY tablename, indexname', [schema])).rows;
}
async function storage(client, schema) {
  return (await client.query(`SELECT c.relname AS name, c.relkind AS kind, pg_relation_size(c.oid)::bigint::text AS bytes,
      i.indrelid::regclass::text AS on_table
    FROM pg_class c LEFT JOIN pg_index i ON i.indexrelid=c.oid
    WHERE c.relnamespace=$1::regnamespace AND c.relkind IN ('r','i') ORDER BY c.relkind, c.relname`, [schema])).rows;
}
module.exports = {tables, schemaSql, currentIndexes, proposedIndexes, migrationFile, migrationFiles, dataSql, createSchema,
  loadAppDataset, applyIndexState, storage, checkedSchema,
  rlsRole, livePolicies, livePolicyStatements, proposedPolicies, policyStatements, policyMigrationFile, applyPolicyState};
