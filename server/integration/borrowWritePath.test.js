"use strict";
// Round 7 (2026-12-23): the set-based borrowing write path does exactly what the original
// statement-per-row code did (benchmarks/borrowWritePathBaseline.js), on the benchmark schema
// with the live inventory triggers: the same advisory locks, the same item rows, reservations
// and low-stock alerts, and the same closure notices in the same order. It also checks why the
// closure locks stay a statement of their own: a check that has to wait for another session's
// closure lock must see the closure that session committed. Run: npm run test:sql:writepath
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const wp = require('../benchmarks/borrowWritePathSupport');
const baseline = require('../benchmarks/borrowWritePathBaseline');
const closures = require('../utils/calendarClosures');
const {reserveRequestItems} = require('../controllers/borrowController');
const {notifyClosureImpact} = require('../controllers/closureController');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// Runs fn inside a transaction on its own pooled connection, returns what it locked and wrote, rolls back.
async function inTransaction(pool, identifier, fn, inventoryIds = []) {
  const client = await wp.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    const before = await wp.marks(client.raw, identifier);
    if (inventoryIds.length) await client.raw.query(`SELECT id FROM ${identifier}.inventory WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE`, [inventoryIds]);
    client.run.statements = 0;
    const result = await fn(client);
    const statements = client.run.statements;
    const locks = await wp.heldAdvisoryLocks(client.raw);
    const written = await wp.writeSnapshot(client.raw, identifier, before, inventoryIds);
    return {result: result ?? null, statements, locks, written};
  } finally { await client.raw.query('ROLLBACK').catch(() => {}); await client.release(); }
}

async function waitUntilBlocked(admin, pid) {
  for (let i = 0; i < 100; i++) {
    const row = (await admin.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1', [pid])).rows[0];
    if (row?.wait_event_type === 'Lock') return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return false;
}

test('round 7 borrowing write path locks and writes exactly what the original code did', {skip}, async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  const s = identifier;
  await admin.connect();
  let pool;
  try {
    await support.createSchema(admin, identifier);
    const {anchor} = await support.loadAppDataset(admin, identifier, 3000);
    await wp.prepareWritePathTables(admin, identifier);
    pool = new Pool({...config, max: 3});

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await wp.vacuumWritePathTables(admin, identifier);

      await t.test(`${state}: the closure check takes the same advisory locks and finds the same closure`, async () => {
        const cases = [
          [addDays(anchor, 20), addDays(anchor, 20)], [addDays(anchor, 20), addDays(anchor, 22)],
          [addDays(anchor, 20), addDays(anchor, 50)], [addDays(anchor, 20), addDays(anchor, 80)],
          // Overlaps the synthetic closures (typhoon at +5..+6, department 5 audit at +10..+12 08:00-12:00).
          [addDays(anchor, 4), addDays(anchor, 7)], [addDays(anchor, 10), addDays(anchor, 10)],
        ];
        for (const dates of cases) for (const departmentId of [null, 5]) {
          const original = await inTransaction(pool, identifier, c => baseline.findClosure(c, dates, departmentId));
          const app = await inTransaction(pool, identifier, c => closures.findClosure(c, dates, departmentId));
          assert.deepEqual(app.locks, original.locks, `locks for ${dates}`);
          assert.deepEqual(app.result, original.result, `closure found for ${dates}`);
          const span = closures.datesBetween(dates[0], dates[1]).length;
          assert.equal(app.locks.length, 1 + span);
          assert.equal(original.statements, 2 + span);
          assert.equal(app.statements, 2);
        }
        assert.ok((await inTransaction(pool, identifier, c => closures.findClosure(c, [addDays(anchor, 4), addDays(anchor, 7)], null))).result,
          'fixture: the typhoon closure is found');
        // Invalid range: only the global lock, as before.
        for (const fn of [baseline.lockClosureDates, closures.lockClosureDates]) {
          const run = await inTransaction(pool, identifier, c => fn(c, '2026-02-30', '2026-03-01'));
          assert.equal(run.locks.length, 1);
        }
      });

      await t.test(`${state}: a check that waits for a closure lock sees the closure committed behind it`, async () => {
        const date = addDays(anchor, 60);
        const holder = await wp.benchClient(pool, identifier);
        const waiter = await wp.benchClient(pool, identifier);
        try {
          await holder.query('BEGIN');
          await closures.lockClosureDates(holder, date, date);
          await waiter.query('BEGIN');
          const waiterPid = (await waiter.raw.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          const pending = closures.findClosure(waiter, [date, date], null);
          assert.equal(await waitUntilBlocked(admin, waiterPid), true, 'the check waits for the lock');
          await holder.query(`INSERT INTO public.calendar_closures (id, title, is_active, department_id, start_date, end_date, source_kind)
            VALUES (9001, 'Committed while the check waited', true, NULL, $1::date, $1::date, 'official_holiday')`, [date]);
          await holder.query('COMMIT');
          const found = await pending;
          assert.equal(found?.title, 'Committed while the check waited');
          await waiter.query('ROLLBACK');

          // Why the locks are not folded into the closure SELECT: a statement's snapshot is taken
          // before it waits, so a combined statement misses the closure committed during the wait.
          await holder.query('BEGIN');
          await closures.lockClosureDates(holder, date, date);
          await waiter.query('BEGIN');
          // The locks are the preserved side of the join, so the statement has to take them.
          const combined = waiter.query(`WITH locked AS MATERIALIZED (
              SELECT count(pg_advisory_xact_lock(hashtextextended(lock_key, 0))) AS n FROM unnest($1::text[]) AS lock_key)
            SELECT locked.n, c.title FROM locked
              LEFT JOIN public.calendar_closures c ON c.is_active AND c.start_date <= $2::date AND c.end_date >= $2::date AND c.id = 9002`,
          [['calendar-closures:global', `calendar-closure:${date}`], date]);
          assert.equal(await waitUntilBlocked(admin, waiterPid), true);
          await holder.query(`INSERT INTO public.calendar_closures (id, title, is_active, department_id, start_date, end_date, source_kind)
            VALUES (9002, 'Missed by a combined statement', true, NULL, $1::date, $1::date, 'official_holiday')`, [date]);
          await holder.query('COMMIT');
          const missed = (await combined).rows;
          assert.equal(Number(missed[0].n), 2, 'both locks were taken');
          assert.equal(missed[0].title, null, 'the closure committed during the wait is not seen');
          await waiter.query('ROLLBACK');
        } finally {
          await holder.raw.query('ROLLBACK').catch(() => {}); await waiter.raw.query('ROLLBACK').catch(() => {});
          await holder.release(); await waiter.release();
          await admin.query(`DELETE FROM ${s}.calendar_closures WHERE id IN (9001, 9002)`);
        }
      });

      await t.test(`${state}: a submission's items, reservations and low-stock alerts are the same`, async () => {
        const nextId = Number((await admin.query(`SELECT max(id) + 1 AS id FROM ${s}.borrow_requests`)).rows[0].id);
        const available = (await admin.query(`SELECT id, greatest(0, quantity + coalesce(additional_qty,0) - coalesce(replaces,0) - coalesce(missing,0)
            - coalesce(breakage,0) - coalesce(defective,0) - coalesce(total_loss,0) - coalesce(reserved_quantity,0) - coalesce(borrowed_quantity,0)) AS available,
            low_stock_threshold FROM ${s}.inventory ORDER BY id`)).rows;
        const roomy = available.filter(r => r.available > r.low_stock_threshold + 20).map(r => Number(r.id));
        assert.ok(roomy.length >= 12, 'fixture needs items with room');
        // Quantities that take an item from above its threshold to at or below it (fires the alert).
        const crossing = (id) => { const r = available.find(a => Number(a.id) === id); return r.available - r.low_stock_threshold; };
        const cases = [
          {name: 'one item', items: [{inventoryId: roomy[0], quantity: 2}]},
          {name: 'two items, ids as strings', items: [{inventoryId: String(roomy[3]), quantity: 1}, {inventoryId: String(roomy[1]), quantity: 4}]},
          {name: 'ten items, unsorted', items: roomy.slice(0, 10).reverse().map((id, i) => ({inventoryId: id, quantity: 1 + (i % 3)}))},
          {name: 'one item crosses the low-stock threshold', items: [{inventoryId: roomy[10], quantity: 1}, {inventoryId: roomy[11], quantity: crossing(roomy[11])}]},
          // Validation rejects a repeated item before this point; the helper still adds both, as two per-item updates did.
          {name: 'the same item twice (helper contract)', items: [{inventoryId: roomy[5], quantity: 1}, {inventoryId: roomy[5], quantity: 2}]},
          {name: 'two items cross the threshold', items: [{inventoryId: roomy[11], quantity: crossing(roomy[11])}, {inventoryId: roomy[10], quantity: crossing(roomy[10])}]},
        ];
        for (const {name, items} of cases) {
          const ids = [...new Set(items.map(i => Number(i.inventoryId)))].sort((a, b) => a - b);
          const original = await inTransaction(pool, identifier, c => baseline.originalReserveRequestItems(c, nextId, items), ids);
          const app = await inTransaction(pool, identifier, c => reserveRequestItems(c, nextId, items), ids);
          assert.deepEqual(app.written.items, original.written.items, `${name}: item rows`);
          assert.deepEqual(app.written.inventory, original.written.inventory, `${name}: reservations`);
          assert.deepEqual(app.written.notificationSet, original.written.notificationSet, `${name}: low-stock alerts`);
          assert.equal(original.statements, 2 * items.length);
          assert.equal(app.statements, 2);
          assert.equal(app.written.items.length, items.length);
          if (name.startsWith('the same item twice')) {
            const reserved = Number((await admin.query(`SELECT reserved_quantity FROM ${s}.inventory WHERE id = $1`, [roomy[5]])).rows[0].reserved_quantity);
            assert.equal(app.written.inventory[0].reserved_quantity, reserved + 3, 'both quantities reserved');
          }
          assert.ok(app.written.inventory.every(r => r.updated_now), `${name}: updated_at = now()`);
          if (name === 'one item crosses the low-stock threshold') {
            assert.ok(app.written.notifications.length > 0, 'fixture: the alert fired');
            assert.deepEqual(app.written.notifications, original.written.notifications, `${name}: alerts in the same order`);
          }
          if (name === 'two items cross the threshold') {
            assert.equal(new Set(app.written.notifications.map(n => n.entity_id)).size, 2, 'fixture: both alerts fired');
          }
        }
      });

      await t.test(`${state}: closure notices are the same rows in the same order`, async () => {
        const rows = (await admin.query(`SELECT id, user_id, assigned_professor_user_id, status, borrow_date, return_date, start_time, end_time
          FROM ${s}.borrow_requests WHERE status IN ('Pending','Validated','Approved','Borrowed') ORDER BY id LIMIT 60`)).rows;
        assert.ok(rows.some(r => r.status === 'Borrowed' && r.assigned_professor_user_id) && rows.some(r => r.status !== 'Borrowed'), 'fixture needs mixed statuses');
        // Edge cases: no student account; no assigned professor.
        const edited = rows.map((r, i) => i === 1 ? {...r, user_id: null} : i === 2 ? {...r, assigned_professor_user_id: null} : r);
        for (const requests of [[], edited.slice(0, 1), edited.slice(0, 3), edited]) {
          const original = await inTransaction(pool, identifier, c => baseline.originalNotifyClosureImpact(c, requests, 'Typhoon "Ondoy" suspension'));
          const app = await inTransaction(pool, identifier, c => notifyClosureImpact(c, requests, 'Typhoon "Ondoy" suspension'));
          assert.deepEqual(app.written.notifications, original.written.notifications, `${requests.length} requests: notices`);
          assert.equal(app.statements, original.written.notifications.length ? 1 : 0);
          assert.equal(original.statements, original.written.notifications.length);
        }
      });
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await admin.end();
  }
});
