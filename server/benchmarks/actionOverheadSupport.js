"use strict";
// Round 10 (2026-12-23): support for the action-overhead benchmark (benchmarks/actionOverhead.js)
// and its equivalence test (integration/actionOverhead.test.js): the lazy expiry that many
// handlers run first, and the notices an action sends.
// Builds on the round 8 schema (handoverSupport.js: inventory.updated_at and the two live
// inventory triggers) and the round 6 job schema (overdueJobSupport.js: borrow_requests.updated_at,
// the notifications and audit_logs defaults), which is what processExpiredRequests writes.

const ho = require('./handoverSupport');
const job = require('./overdueJobSupport');

const tables = ['borrow_requests', 'borrow_request_items', 'inventory', 'calendar_events', 'notifications', 'audit_logs'];
const ACTIVE = `status IN ('Pending','Validated','Approved')`;
const TODAY = `(now() AT TIME ZONE 'Asia/Manila')::date`;

async function prepareOverheadTables(client, identifier) {
  const s = identifier;
  await ho.prepareHandoverTables(client, identifier);
  await job.prepareJobTables(client, identifier);
  // The borrow dates as loaded, so every due count starts from the same data.
  await client.query(`CREATE TABLE ${s}.bench_borrow_dates AS SELECT id, borrow_date FROM ${s}.borrow_requests`);
  await vacuumOverheadTables(client, identifier);
}

// analyze = false between timed runs: their rows are rolled back, so the statistics do not change,
// and an ANALYZE makes the next statement on the table rebuild its cached metadata (about 2 ms on
// the first statement after it, measured 2026-12-23), which is not what an action pays.
async function vacuumOverheadTables(client, identifier, {analyze = true} = {}) {
  for (const t of tables) await client.query(`VACUUM ${analyze ? '(ANALYZE) ' : ''}${identifier}.${t}`);
}

// Exactly n active requests due for expiry (borrow date before today in Manila), chosen by a hash
// of the id so they are spread over the table, and moved 1-5 days back (the synthetic data holds
// no active request whose date has passed); every other active request whose date has passed
// is moved 1-20 days ahead. The due requests' inventory rows get enough reserved units for their
// reservations to be given back (the synthetic counters are not built from the requests). n = null
// restores the loaded dates. status: choose the n among requests in that status only.
// Committed, so every timed run sees the same rows.
async function setDueCount(client, identifier, n, {status = null} = {}) {
  const s = identifier;
  await client.query('BEGIN');
  try {
    await client.query(`UPDATE ${s}.borrow_requests r SET borrow_date = o.borrow_date FROM ${s}.bench_borrow_dates o
      WHERE o.id = r.id AND r.borrow_date <> o.borrow_date`);
    let due = [];
    if (n != null) {
      due = (await client.query(`SELECT id FROM ${s}.borrow_requests WHERE ${ACTIVE} AND ($2::text IS NULL OR status = $2)
        ORDER BY md5(id::text) LIMIT $1`, [n, status])).rows.map(r => Number(r.id));
      await client.query(`UPDATE ${s}.borrow_requests SET borrow_date = ${TODAY} + 1 + (id % 20)::int
        WHERE ${ACTIVE} AND borrow_date < ${TODAY} AND NOT (id = ANY($1::bigint[]))`, [due]);
      await client.query(`UPDATE ${s}.borrow_requests SET borrow_date = ${TODAY} - 1 - (id % 5)::int
        WHERE id = ANY($1::bigint[])`, [due]);
      await client.query(`UPDATE ${s}.inventory i SET reserved_quantity = coalesce(i.reserved_quantity, 0) + t.total + 1000
        FROM (SELECT inventory_id, sum(quantity)::int AS total FROM ${s}.borrow_request_items
               WHERE request_id = ANY($1::bigint[]) GROUP BY inventory_id) t WHERE i.id = t.inventory_id`, [due]);
    }
    await client.query('COMMIT');
    const count = (await client.query(`SELECT count(*)::int AS n FROM ${s}.borrow_requests WHERE ${ACTIVE} AND borrow_date < ${TODAY}`)).rows[0].n;
    if (n != null && count !== n) throw new Error(`expected ${n} due requests, found ${count}`);
    return due;
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}

async function marks(client, identifier) {
  const s = identifier;
  return (await client.query(`SELECT (SELECT coalesce(max(id), 0) FROM ${s}.notifications)::text AS notifications,
    (SELECT coalesce(max(id), 0) FROM ${s}.audit_logs)::text AS audit_logs`)).rows[0];
}

// What an expiry run wrote, read inside its transaction just before its COMMIT.
async function expirySnapshot(client, identifier, before) {
  const s = identifier;
  const requests = (await client.query(`SELECT id::text, status, updated_at = now() AS updated_now FROM ${s}.borrow_requests r
    WHERE updated_at = now() ORDER BY r.id`)).rows;
  const inventory = (await client.query(`SELECT id::text, reserved_quantity FROM ${s}.inventory i WHERE updated_at = now() ORDER BY i.id`)).rows;
  const events = (await client.query(`SELECT count(*)::int AS n FROM ${s}.calendar_events e
    WHERE e.borrow_request_id = ANY($1::bigint[])`, [requests.map(r => r.id)])).rows[0].n;
  const notifications = (await client.query(`SELECT recipient_user_id, type, title, message, related_path, entity_type, entity_id,
      created_at = now() AS created_now, notification_key FROM ${s}.notifications WHERE id > $1 ORDER BY id`, [before.notifications])).rows;
  const audit = (await client.query(`SELECT actor_user_id, action, entity_type, entity_id, old_values, new_values, metadata
    FROM ${s}.audit_logs WHERE id > $1 ORDER BY id`, [before.audit_logs])).rows;
  return {requests, inventory, events, notifications, audit};
}

// pool.connect() for the expiry functions, as the controllers call them: every statement on
// every connection is counted and "public." re-pointed to the benchmark schema. A COMMIT is
// replaced by a snapshot of what the run wrote and a ROLLBACK, so every run starts from the same
// rows. run.snapshot stays null when nothing reached a COMMIT (no transaction, or one that ended
// in ROLLBACK). capture = false (timed runs): no marks and no snapshot, the COMMIT is only
// replaced by the ROLLBACK.
function instrumentedPool(pool, identifier, {capture = true} = {}) {
  const run = {statements: 0, snapshot: null, connections: 0};
  const rewrite = (sql) => sql.replaceAll('public.', identifier + '.');
  return {
    run,
    async connect() {
      const client = await pool.connect();
      run.connections += 1;
      const before = capture ? await marks(client, identifier) : null;
      return {
        async query(sql, values) {
          run.statements += 1;
          if (sql === 'COMMIT') {
            if (capture) run.snapshot = await expirySnapshot(client, identifier, before);
            return client.query('ROLLBACK');
          }
          return client.query(rewrite(sql), values);
        },
        release(error) { client.release(error); },
      };
    },
  };
}

// Notices of the actions that send several, as the handlers build them (fictional text).
// Each is [{to, entry}] in the order the handler sends them.
function noticeSets({studentId, professorId, departmentId, requestId}) {
  const entry = (type, title, relatedPath) => ({type, title, message: `BR-${String(requestId).padStart(3, '0')} ${title.toLowerCase()}.`,
    relatedPath, entityType: 'borrowing_request', entityId: requestId});
  return {
    submission: [{to: {user: professorId}, entry: entry('borrowing_submitted', 'New borrowing request', '/professor/requests')},
      {to: {roles: ['admin']}, entry: entry('borrowing_submitted', 'New borrowing request', '/admin/requests')}],
    authorization: [{to: {roles: ['admin']}, entry: entry('professor_authorized', 'Professor authorization completed', '/admin/requests')},
      {to: {departmentId, role: 'staff'}, entry: entry('custodian_review_ready', 'Request ready for custodian review', '/admin/requests')},
      {to: {user: studentId}, entry: entry('professor_authorized', 'Professor authorization completed', '/my-requests')}],
    verification: [{to: {user: studentId}, entry: entry('custodian_verified', 'Request verified by stockroom', '/my-requests')},
      {to: {roles: ['admin']}, entry: entry('custodian_head_approval_ready', 'Request ready for final approval', '/admin/requests')}],
    cancellation: [{to: {user: studentId}, entry: entry('borrowing_cancelled', 'Borrowing request cancelled', '/my-requests')},
      {to: {departmentId, role: 'staff'}, entry: entry('borrowing_cancelled', 'Borrowing request cancelled', '/admin/requests')},
      {to: {roles: ['admin']}, entry: entry('borrowing_cancelled', 'Borrowing request cancelled', '/admin/requests')}],
  };
}

// The notices a run wrote, in id order (the order each recipient sees them), and as a sorted
// multiset (the order within one role's recipients is the plan's, in both versions).
async function noticeSnapshot(client, identifier, before) {
  const rows = (await client.query(`SELECT recipient_user_id, type, title, message, related_path, entity_type, entity_id,
      read_at, created_at = now() AS created_now, notification_key FROM ${identifier}.notifications WHERE id > $1 ORDER BY id`,
  [before.notifications])).rows;
  return {rows, set: rows.map(r => JSON.stringify(r)).sort()};
}

module.exports = {tables, prepareOverheadTables, vacuumOverheadTables, setDueCount, marks, expirySnapshot, instrumentedPool,
  noticeSets, noticeSnapshot, benchClient: ho.benchClient};
