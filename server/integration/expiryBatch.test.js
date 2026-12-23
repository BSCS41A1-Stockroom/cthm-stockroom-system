"use strict";
// Round 11 (2026-12-23): the set-based request expiry (processExpiredRequests in
// controllers/overdueController.js) commits what the original per-request loop
// (benchmarks/expiryBatchBaseline.js) committed, on the benchmark schema, under the live indexes
// and with migrations 050-052:
//   - the same requests expired, reservations given back, calendar events deleted, notices and
//     audit entries (in the same id order), and the same result, for 0 to 25 expired requests,
//     each active status alone, requests that share inventory rows or hold several items, an item
//     listed twice, a request without an account and a notice that already exists;
//   - 5 statements for any number of expired requests (the original: 4 + 5 or 6 per request), and
//     the same 4 when none has expired;
//   - the same error, naming the same request, and nothing written when a reservation is short
//     (too few units reserved, or none recorded);
//   - nothing done while another session holds the expiry lock;
//   - a reservation or an item quantity committed by another session while the expiry waits for
//     its row lock is counted, as the original counted it.
// Run: npm run test:sql:expiry
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {setTimeout: sleep} = require('node:timers/promises');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const job = require('../benchmarks/overdueJobSupport');
const ao = require('../benchmarks/actionOverheadSupport');
const baseline = require('../benchmarks/expiryBatchBaseline');
const {processExpiredRequests} = require('../controllers/overdueController');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;
const EXPIRY_LOCK = "SELECT pg_advisory_xact_lock(hashtextextended('request-expiration', 0))";

test('round 11 set-based expiry writes what the per-request expiry wrote', {skip}, async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  const s = identifier;
  await admin.connect();
  let pool;
  try {
    await support.createSchema(admin, identifier);
    await support.loadAppDataset(admin, identifier, 3000);
    await ao.prepareOverheadTables(admin, identifier);
    pool = new Pool({...config, max: 4});
    const rows = async (sql, values) => (await admin.query(sql, values)).rows;

    async function expiry(variant) {
      const instrumented = ao.instrumentedPool(pool, identifier);
      let result = null; let error = null;
      try { result = await (variant === 'original' ? baseline.processExpiredRequests(instrumented) : processExpiredRequests(instrumented)); } catch (e) { error = e.message; }
      return {result, error, ...instrumented.run};
    }
    // The original's statements for these requests: BEGIN, try-lock, SELECT, then per request the
    // item read, the release (when it has items), the update, the delete, the notice (when it has
    // an account) and the audit entry, then COMMIT.
    async function originalStatements(ids) {
      const perRequest = await rows(`SELECT r.id, r.user_id IS NOT NULL AS has_user,
          EXISTS (SELECT 1 FROM ${s}.borrow_request_items i WHERE i.request_id = r.id) AS has_items
        FROM ${s}.borrow_requests r WHERE r.id = ANY($1::bigint[])`, [ids]);
      return 4 + perRequest.reduce((n, r) => n + 4 + (r.has_items ? 1 : 0) + (r.has_user ? 1 : 0), 0);
    }
    async function same(name, ids, {statements = true} = {}) {
      const original = await expiry('original');
      const app = await expiry('app');
      assert.equal(app.error, original.error, `${name}: error`);
      assert.deepEqual(app.result, original.result, `${name}: result`);
      assert.deepEqual(app.snapshot, original.snapshot, `${name}: rows written`);
      if (statements && !original.error) {
        assert.equal(original.statements, await originalStatements(ids), `${name}: original statements`);
        assert.equal(app.statements, ids.length ? 5 : 4, `${name}: round 11 statements`);
      }
      return {original, app};
    }
    // Waits until a session of this database waits for a row lock (the expiry behind another session).
    async function blockedOnLock() {
      for (let i = 0; i < 200; i++) {
        const [w] = await rows(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        if (w.n > 0) return;
        await sleep(25);
      }
      throw new Error('the expiry never waited for the lock');
    }

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await job.jobIndexes(admin, identifier);
      await ao.vacuumOverheadTables(admin, identifier);

      await t.test(`${state}: 0 to 25 expired requests: the same rows, 5 statements`, async () => {
        for (const n of [0, 1, 2, 5, 25]) {
          const due = await ao.setDueCount(admin, identifier, n);
          const {original, app} = await same(`n=${n}`, due);
          assert.equal(original.error, null, `n=${n}: ${original.error}`);
          assert.equal(original.result.processed, n);
          assert.deepEqual(original.snapshot.requests.map(r => Number(r.id)), [...due].sort((a, b) => a - b), `n=${n}: the due requests`);
          assert.ok(original.snapshot.requests.every(r => r.status === 'Expired'));
          assert.equal(original.snapshot.audit.length, n);
          assert.equal(original.snapshot.events, 0, `n=${n}: events deleted`);
          if (n === 25) {
            const [shape] = await rows(`SELECT
                (SELECT count(*)::int FROM (SELECT inventory_id FROM ${s}.borrow_request_items WHERE request_id = ANY($1::bigint[])
                  GROUP BY inventory_id HAVING count(DISTINCT request_id) > 1) shared) AS shared_items,
                (SELECT count(*)::int FROM (SELECT request_id FROM ${s}.borrow_request_items WHERE request_id = ANY($1::bigint[])
                  GROUP BY request_id HAVING count(*) > 1) multi) AS multi_item_requests,
                (SELECT count(*)::int FROM ${s}.calendar_events WHERE borrow_request_id = ANY($1::bigint[])) AS events`, [due]);
            assert.ok(shape.shared_items > 0, 'fixture: expired requests that share an inventory row');
            assert.ok(shape.multi_item_requests > 0, 'fixture: an expired request with several items');
            assert.ok(shape.events > 0, 'fixture: expired requests with calendar events');
            assert.ok(original.snapshot.inventory.length > 0);
          }
          if (n > 0) assert.equal(app.connections, 1);
        }
        for (const status of ['Pending', 'Validated', 'Approved']) {
          const due = await ao.setDueCount(admin, identifier, 1, {status});
          const {original} = await same(status, due);
          assert.deepEqual(original.snapshot.requests.map(r => Number(r.id)), due, `${status}: the due request`);
        }
      });

      await t.test(`${state}: an item listed twice, a request without an account, a notice already sent`, async () => {
        const due = await ao.setDueCount(admin, identifier, 5);
        const [item] = await rows(`SELECT request_id, inventory_id, quantity FROM ${s}.borrow_request_items
          WHERE request_id = ANY($1::bigint[]) ORDER BY request_id, inventory_id LIMIT 1`, [due]);
        const [added] = await rows(`INSERT INTO ${s}.borrow_request_items (request_id, inventory_id, quantity) VALUES ($1, $2, $3) RETURNING id`,
          [item.request_id, item.inventory_id, item.quantity]);
        try { await same('item listed twice', due); } finally { await admin.query(`DELETE FROM ${s}.borrow_request_items WHERE id = $1`, [added.id]); }

        const [owner] = await rows(`SELECT id, user_id FROM ${s}.borrow_requests WHERE id = $1`, [due[1]]);
        assert.ok(owner.user_id, 'fixture: the request has an account');
        await admin.query(`UPDATE ${s}.borrow_requests SET user_id = NULL WHERE id = $1`, [owner.id]);
        try {
          const {original} = await same('request without an account', due);
          assert.equal(original.snapshot.notifications.length, 4);
          assert.equal(original.snapshot.audit.length, 5);
        } finally { await admin.query(`UPDATE ${s}.borrow_requests SET user_id = $2 WHERE id = $1`, [owner.id, owner.user_id]); }

        const [student] = await rows(`SELECT id, user_id FROM ${s}.borrow_requests WHERE id = $1`, [due[2]]);
        const [sent] = await rows(`INSERT INTO ${s}.notifications (recipient_user_id, type, title, message, notification_key)
          VALUES ($1, 'borrowing_expired', 'Earlier', 'Earlier', $2) RETURNING id`, [student.user_id, `request-expired:${student.id}:${student.user_id}`]);
        try {
          const {original} = await same('notice already sent', due);
          assert.equal(original.result.notificationsCreated, 4);
        } finally { await admin.query(`DELETE FROM ${s}.notifications WHERE id = $1`, [sent.id]); }
      });

      await t.test(`${state}: a short reservation: the same error, nothing written`, async () => {
        const due = await ao.setDueCount(admin, identifier, 25);
        const [shared] = await rows(`SELECT inventory_id, array_agg(request_id ORDER BY request_id) AS requests FROM (
            SELECT DISTINCT inventory_id, request_id FROM ${s}.borrow_request_items WHERE request_id = ANY($1::bigint[])) x
          GROUP BY inventory_id HAVING count(*) > 1 ORDER BY inventory_id LIMIT 1`, [due]);
        const [first] = await rows(`SELECT sum(quantity)::int AS q FROM ${s}.borrow_request_items WHERE request_id = $1 AND inventory_id = $2`,
          [shared.requests[0], shared.inventory_id]);
        const [kept] = await rows(`SELECT reserved_quantity FROM ${s}.inventory WHERE id = $1`, [shared.inventory_id]);
        try {
          // Exactly the units all the expired requests hold: every one fits, nothing is left reserved.
          const [all] = await rows(`SELECT sum(quantity)::int AS q FROM ${s}.borrow_request_items WHERE request_id = ANY($1::bigint[]) AND inventory_id = $2`,
            [due, shared.inventory_id]);
          await admin.query(`UPDATE ${s}.inventory SET reserved_quantity = $2 WHERE id = $1`, [shared.inventory_id, all.q]);
          const exact = await same('exact fit', due);
          assert.equal(exact.original.error, null, `exact fit: ${exact.original.error}`);
          assert.equal(exact.original.snapshot.inventory.find(r => r.id === String(shared.inventory_id)).reserved_quantity, 0);
          // Enough for the first request that holds it, not the second.
          await admin.query(`UPDATE ${s}.inventory SET reserved_quantity = $2 WHERE id = $1`, [shared.inventory_id, first.q]);
          const short = await same('short on the second request', due);
          assert.equal(short.original.error, `Inventory reservation is inconsistent for expired request '${shared.requests[1]}'.`);
          assert.equal(short.original.snapshot, null); assert.equal(short.app.snapshot, null);
          assert.equal(short.app.statements, 5, 'BEGIN, try-lock, SELECT, the expiry statement, ROLLBACK');
          // No reserved units recorded: the first request that holds it.
          await admin.query(`UPDATE ${s}.inventory SET reserved_quantity = NULL WHERE id = $1`, [shared.inventory_id]);
          const none = await same('no reservation recorded', due);
          assert.equal(none.original.error, `Inventory reservation is inconsistent for expired request '${shared.requests[0]}'.`);
        } finally { await admin.query(`UPDATE ${s}.inventory SET reserved_quantity = $2 WHERE id = $1`, [shared.inventory_id, kept.reserved_quantity]); }
      });

      await t.test(`${state}: another session holds the expiry lock`, async () => {
        const holder = await pool.connect();
        try {
          await holder.query('BEGIN');
          await holder.query(EXPIRY_LOCK);
          await ao.setDueCount(admin, identifier, 3);
          const {original, app} = await same('lock held', [], {statements: false});
          assert.deepEqual(original.result, {processed: 0, notificationsCreated: 0, skipped: true});
          assert.equal(original.snapshot, null);
          assert.deepEqual([original.statements, app.statements], [3, 3]);
        } finally { await holder.query('ROLLBACK').catch(() => {}); holder.release(); }
      });

      await t.test(`${state}: a change committed while the expiry waits for a row lock is counted`, async () => {
        const due = await ao.setDueCount(admin, identifier, 5);
        const [item] = await rows(`SELECT id, request_id, inventory_id, quantity FROM ${s}.borrow_request_items
          WHERE request_id = ANY($1::bigint[]) ORDER BY request_id DESC, inventory_id DESC LIMIT 1`, [due]);
        // Each variant: another session changes a row the expiry must lock, the expiry starts and
        // waits, the other session commits, and the change is undone after the run.
        async function behind(variant, change, undo) {
          const other = await pool.connect();
          try {
            await other.query('BEGIN');
            await other.query(change);
            const run = expiry(variant);
            await blockedOnLock();
            await other.query('COMMIT');
            return await run;
          } finally { await other.query('ROLLBACK').catch(() => {}); other.release(); await admin.query(undo); }
        }
        const cases = [
          ['reserved units added', `UPDATE ${s}.inventory SET reserved_quantity = reserved_quantity + 7 WHERE id = ${Number(item.inventory_id)}`,
            `UPDATE ${s}.inventory SET reserved_quantity = reserved_quantity - 7 WHERE id = ${Number(item.inventory_id)}`],
          ['item quantity raised', `UPDATE ${s}.borrow_request_items SET quantity = quantity + 2 WHERE id = ${Number(item.id)}`,
            `UPDATE ${s}.borrow_request_items SET quantity = quantity - 2 WHERE id = ${Number(item.id)}`],
        ];
        const [before] = await rows(`SELECT reserved_quantity FROM ${s}.inventory WHERE id = $1`, [item.inventory_id]);
        const [total] = await rows(`SELECT sum(quantity)::int AS q FROM ${s}.borrow_request_items WHERE request_id = ANY($1::bigint[]) AND inventory_id = $2`,
          [due, item.inventory_id]);
        for (const [name, change, undo] of cases) {
          const original = await behind('original', change, undo);
          const app = await behind('app', change, undo);
          assert.equal(original.error, null, `${name}: ${original.error}`);
          assert.equal(app.error, null, `${name}: ${app.error}`);
          assert.deepEqual(app.snapshot, original.snapshot, `${name}: rows written`);
          const reserved = Number(original.snapshot.inventory.find(r => r.id === String(item.inventory_id)).reserved_quantity);
          const expected = name === 'reserved units added' ? before.reserved_quantity + 7 - total.q : before.reserved_quantity - total.q - 2;
          assert.equal(reserved, expected, `${name}: the committed change is counted`);
        }
      });
      await ao.setDueCount(admin, identifier, null);
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
