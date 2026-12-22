"use strict";
// Round 8 (2026-12-23): the set-based hand-over code does what the original per-item code did
// (benchmarks/handoverBaseline.js), on the benchmark schema with the live inventory triggers:
//   - every item's commitment from the multi-item query equals the single-item query's;
//   - a staff status change (release, rejection) returns the same refusal or error and writes the
//     same counters, asset rows and assignments; at release it sends 3 statements, not 3 per item;
//   - giving reservations back (cancel, withdraw, professor rejection, reschedule, expiry) writes
//     the same counters and fails on the same item, in one statement instead of one per item;
//   - both take the inventory row locks in id order (no new deadlock), and a counter change that
//     another session commits while the release waits is counted.
// Run: npm run test:sql:handover
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const ho = require('../benchmarks/handoverSupport');
const baseline = require('../benchmarks/handoverBaseline');
const {applyStatusInventory} = require('../controllers/borrowController');
const {releaseReservedItems} = require('../utils/reservations');
const {loadInventoryCommitment, loadInventoryCommitments} = require('../utils/inventoryCommitments');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

// Builds the request (untimed), runs fn on its own pooled connection, returns what it did; rolls back.
async function run(pool, identifier, setup, fn, inventoryIds, assetIds = []) {
  const client = await ho.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    const ctx = await setup(client.raw);
    const before = await ho.marks(client.raw, identifier);
    client.run.statements = 0;
    let result = null; let error = null;
    try { result = await fn(client, ctx); } catch (e) { error = e.message; }
    const statements = client.run.statements;
    // A refusal from the original code has already sent ROLLBACK: nothing to compare but the answer.
    const written = result?.status || error ? null : await ho.handoverSnapshot(client.raw, identifier, before, inventoryIds, assetIds);
    return {result, error, statements, written};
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

test('round 8 hand-over code returns, locks and writes what the original per-item code did', {skip}, async (t) => {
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
    await ho.prepareHandoverTables(admin, identifier);
    pool = new Pool({...config, max: 3});
    const requestId = Number((await admin.query(`SELECT max(id) + 1000 AS id FROM ${s}.borrow_requests`)).rows[0].id);
    const userId = (await admin.query(`SELECT user_id FROM ${s}.profiles WHERE role = 'student' ORDER BY user_id LIMIT 1`)).rows[0].user_id;
    const staffId = (await admin.query(`SELECT user_id FROM ${s}.profiles WHERE role = 'staff' ORDER BY user_id LIMIT 1`)).rows[0].user_id;
    const bulk = (await admin.query(`SELECT id FROM ${s}.inventory WHERE tracking_type = 'bulk' ORDER BY id LIMIT 12`)).rows.map(r => Number(r.id));
    const borrowDate = anchor; const returnDate = addDays(anchor, 2);

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await ho.vacuumHandoverTables(admin, identifier);

      await t.test(`${state}: the multi-item commitment query gives every item the single-item answer`, async () => {
        const all = (await admin.query(`SELECT id FROM ${s}.inventory ORDER BY id`)).rows.map(r => r.id);
        const excluded = (await admin.query(`SELECT id FROM ${s}.borrow_requests WHERE status IN ('Borrowed','Approved') ORDER BY id LIMIT 2`)).rows.map(r => r.id);
        const client = await ho.benchClient(pool, identifier);
        try {
          await client.raw.query('BEGIN');
          // Malformed rows the single-item query flags: a negative quantity, more returned than
          // lent, and a backwards interval; and an item with no commitments at all.
          const odd = Number(all[3]); const bad = requestId + 500;
          await client.raw.query(`INSERT INTO ${s}.borrow_requests (id, status, borrow_date, return_date, created_at)
            VALUES ($1, 'Approved', $2, $3, now()), ($1 + 1, 'Borrowed', $2, $3, now()), ($1 + 2, 'Pending', $3, $2, now())`, [bad, addDays(anchor, 3), addDays(anchor, 5)]);
          await client.raw.query(`INSERT INTO ${s}.borrow_request_items (request_id, inventory_id, quantity) VALUES ($1, $2, -1), ($1 + 1, $2, 2), ($1 + 2, $2, 4)`, [bad, odd]);
          await client.raw.query(`INSERT INTO ${s}.borrowing_return_items (return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, created_at)
            VALUES (1, $1 + 1, $2, 3, 0, 0, now())`, [bad, odd]);
          const odder = 888888; // an id with no other commitments, so the backwards date can be the peak
          await client.raw.query(`INSERT INTO ${s}.borrow_requests (id, status, borrow_date, return_date, created_at)
            VALUES ($1 + 3, 'Approved', $2, $3, now()), ($1 + 4, 'Pending', $4, $5, now())`, [bad, addDays(anchor, 1), addDays(anchor, 10), addDays(anchor, 20), addDays(anchor, 19)]);
          await client.raw.query(`INSERT INTO ${s}.borrow_request_items (request_id, inventory_id, quantity) VALUES ($1 + 3, $2, -500), ($1 + 4, $2, 1)`, [bad, odder]);
          for (const exclude of [null, ...excluded, bad]) {
            const ids = [...all, '999999', all[5], String(odder)];
            const many = await loadInventoryCommitments(client, ids, exclude);
            assert.equal(many.size, all.length + 2);
            for (const id of [...all, '999999', String(odder)]) {
              const one = await loadInventoryCommitment(client, id, exclude);
              assert.deepEqual(many.get(String(id)), one, `item ${id}, excluding ${exclude}`);
            }
            assert.equal(many.get(String(odd)).valid, false, 'fixture: malformed item flagged');
            assert.equal(many.get(String(odder)).scheduledPeak, 0, 'fixture: the backwards date (after the negative booking ends) is the peak');
          }
          assert.ok([...(await loadInventoryCommitments(client, all, null)).values()].some(c => c.borrowed > 0 && c.scheduledPeak > 0), 'fixture: real commitments');
        } finally { await client.raw.query('ROLLBACK').catch(() => {}); await client.release(); }
      });

      const statusCase = (items, {status = 'Approved', nextStatus = 'Borrowed', starve = null, poison = null, assets = []} = {}) => ({
        setup: async (raw) => {
          const rows = await ho.buildRequest(raw, identifier, {requestId, status, items, borrowDate, returnDate, userId});
          if (starve) await raw.query(`UPDATE ${s}.inventory SET quantity = 0 WHERE id = $1`, [starve]);
          if (poison) { // another request lent 2 and has 3 recorded back: the commitment data is invalid
            await raw.query(`INSERT INTO ${s}.borrow_requests (id, status, borrow_date, return_date, created_at) VALUES ($1, 'Borrowed', $2, $2, now())`, [requestId + 1, borrowDate]);
            await raw.query(`INSERT INTO ${s}.borrow_request_items (request_id, inventory_id, quantity) VALUES ($1, $2, 2)`, [requestId + 1, poison]);
            await raw.query(`INSERT INTO ${s}.borrowing_return_items (return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, created_at) VALUES (1, $1, $2, 3, 0, 0, now())`, [requestId + 1, poison]);
          }
          const scanned = assets.length ? (await raw.query(`SELECT * FROM ${s}.inventory_assets WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE`, [assets])).rows : [];
          return {rows, scanned};
        },
        args: (ctx) => ({requestId, request: {status, user_id: userId}, nextStatus, items: ctx.rows, scannedAssets: ctx.scanned,
          consumedAssetIds: new Set(), releaseReturnDate: returnDate, userId: staffId}),
      });

      await t.test(`${state}: a staff status change answers and writes the same`, async () => {
        const serialized = Number((await admin.query(`SELECT id FROM ${s}.inventory WHERE tracking_type = 'serialized' ORDER BY id LIMIT 1`)).rows[0].id);
        const freeAssets = (await admin.query(`SELECT id FROM ${s}.inventory_assets WHERE inventory_id = $1 AND next_inspection_date IS NULL ORDER BY id LIMIT 3`, [serialized])).rows.map(r => Number(r.id));
        const dueAsset = Number((await admin.query(`SELECT id FROM ${s}.inventory_assets WHERE inventory_id = $1 AND next_inspection_date <= $2 ORDER BY id LIMIT 1`, [serialized, returnDate])).rows[0].id);
        const items = (ids) => ids.map((id, i) => ({inventoryId: id, quantity: 1 + (i % 3)}));
        const cases = {
          'release, one item': [items(bulk.slice(0, 1))],
          'release, two items': [items(bulk.slice(0, 2))],
          'release, ten items': [items(bulk.slice(0, 10))],
          'release, the same item twice': [[{inventoryId: bulk[0], quantity: 2}, {inventoryId: bulk[0], quantity: 1}, {inventoryId: bulk[1], quantity: 1}]],
          'release, a line of zero units': [[{inventoryId: bulk[0], quantity: 1}, {inventoryId: bulk[1], quantity: 0}]],
          'release, serialized and bulk': [[{inventoryId: bulk[2], quantity: 1}, {inventoryId: serialized, quantity: 2}], {assets: freeAssets.slice(0, 2)}],
          'rejection after approval, three items': [items(bulk.slice(3, 6)), {nextStatus: 'Rejected'}],
          'rejection while pending, two items': [items(bulk.slice(6, 8)), {status: 'Pending', nextStatus: 'Rejected'}],
          // Refusals and errors, each reached after a passing item so the order of the checks matters.
          'refused: not enough units for the second item': [items(bulk.slice(0, 3)), {starve: bulk[1]}],
          'refused: invalid commitments on the second item': [items(bulk.slice(0, 3)), {poison: bulk[1]}],
          'refused: wrong number of serialized assets': [[{inventoryId: bulk[2], quantity: 1}, {inventoryId: serialized, quantity: 2}], {assets: freeAssets.slice(0, 1)}],
          'refused: asset due for inspection': [[{inventoryId: bulk[2], quantity: 1}, {inventoryId: serialized, quantity: 2}], {assets: [freeAssets[0], dueAsset]}],
          'error: an item row is gone': [[{inventoryId: bulk[0], quantity: 1}, {inventoryId: 999999, quantity: 1}]],
        };
        for (const [name, [list, options]] of Object.entries(cases)) {
          const c = statusCase(list, options);
          const ids = [...new Set(list.map(i => i.inventoryId))].sort((a, b) => a - b);
          const assetIds = options?.assets ?? [];
          const consumed = {};
          const call = (variant, fn) => (cl, ctx) => { const args = c.args(ctx); consumed[variant] = args.consumedAssetIds; return fn(cl, args); };
          const original = await run(pool, identifier, c.setup, call('original', baseline.originalStatusInventoryLoop), ids, assetIds);
          const app = await run(pool, identifier, c.setup, call('app', applyStatusInventory), ids, assetIds);
          if (!original.error) assert.deepEqual([...consumed.app], [...consumed.original], `${name}: assets marked as used`);
          assert.deepEqual(app.result, original.result, `${name}: refusal`);
          assert.equal(app.error, original.error, `${name}: error`);
          assert.deepEqual(app.written, original.written, `${name}: written rows`);
          if (name.startsWith('refused')) assert.ok(original.result, `fixture: ${name} is refused`);
          else if (name.startsWith('error')) assert.ok(original.error, `fixture: ${name} fails`);
          else {
            assert.ok(!original.result && !original.error, `fixture: ${name} goes through (${JSON.stringify(original.result ?? original.error)})`);
            assert.ok(app.written.inventory.every(r => r.updated_now), `${name}: updated_at = now()`);
            const k = list.length; const release = (options?.nextStatus ?? 'Borrowed') === 'Borrowed';
            const assetStatements = 2 * assetIds.length;
            assert.equal(original.statements, (release ? 3 : 2) * k + assetStatements, `${name}: original statements`);
            assert.equal(app.statements, (release ? 3 : 2) + assetStatements, `${name}: round 8 statements`);
          }
          if (name === 'release, serialized and bulk') {
            assert.equal(app.written.assignments.length, 2, 'fixture: assets assigned');
            assert.ok(app.written.assets.every(a => a.status === 'borrowed'));
          }
        }
        // Counters that are already wrong: the original stops at the first short item.
        const short = {setup: async (raw) => {
          const rows = await ho.buildRequest(raw, identifier, {requestId, status: 'Approved', items: items(bulk.slice(0, 3)), borrowDate, returnDate, userId});
          await raw.query(`UPDATE ${s}.inventory SET reserved_quantity = 0 WHERE id = $1`, [bulk[1]]);
          return {rows, scanned: []};
        }, args: statusCase([]).args};
        const o = await run(pool, identifier, short.setup, (cl, ctx) => baseline.originalStatusInventoryLoop(cl, short.args(ctx)), bulk.slice(0, 3));
        const a = await run(pool, identifier, short.setup, (cl, ctx) => applyStatusInventory(cl, short.args(ctx)), bulk.slice(0, 3));
        assert.match(o.error, new RegExp(`'${bulk[1]}'`));
        assert.equal(a.error, o.error);
        // The same item twice, with units reserved for the first line only.
        const twice = {setup: async (raw) => {
          const rows = await ho.buildRequest(raw, identifier, {requestId, status: 'Approved', items: [{inventoryId: bulk[0], quantity: 2}, {inventoryId: bulk[0], quantity: 1}, {inventoryId: bulk[1], quantity: 1}], borrowDate, returnDate, userId});
          await raw.query(`UPDATE ${s}.inventory SET reserved_quantity = 2 WHERE id = $1`, [bulk[0]]);
          return {rows, scanned: []};
        }, args: statusCase([]).args};
        const o2 = await run(pool, identifier, twice.setup, (cl, ctx) => baseline.originalStatusInventoryLoop(cl, twice.args(ctx)), bulk.slice(0, 2));
        const a2 = await run(pool, identifier, twice.setup, (cl, ctx) => applyStatusInventory(cl, twice.args(ctx)), bulk.slice(0, 2));
        assert.match(o2.error ?? '', new RegExp(`'${bulk[0]}'`), 'fixture: the second line is short');
        assert.equal(a2.error, o2.error);
      });

      await t.test(`${state}: giving reservations back writes the same and fails on the same item`, async () => {
        const message = (id) => `Inventory counters are inconsistent for item '${id}'.`;
        const cases = [
          [{inventoryId: bulk[0], quantity: 2}],
          [{inventoryId: bulk[1], quantity: 1}, {inventoryId: bulk[0], quantity: 3}],
          bulk.slice(0, 10).map((id, i) => ({inventoryId: id, quantity: 1 + (i % 3)})),
          [{inventoryId: bulk[4], quantity: 1}, {inventoryId: bulk[4], quantity: 2}],
        ];
        for (const list of cases) {
          const ids = [...new Set(list.map(i => i.inventoryId))].sort((a, b) => a - b);
          const setup = (raw) => ho.buildRequest(raw, identifier, {requestId, status: 'Pending', items: list, borrowDate, returnDate, userId});
          const original = await run(pool, identifier, setup, (cl, rows) => baseline.originalReleaseReservedItems(cl, rows, message), ids);
          const app = await run(pool, identifier, setup, (cl, rows) => releaseReservedItems(cl, rows, message), ids);
          assert.equal(app.error, null); assert.equal(original.error, null);
          assert.deepEqual(app.written, original.written, `${list.length} items: counters`);
          assert.equal(original.statements, list.length);
          assert.equal(app.statements, 1);
        }
        // Short items: the second of three, then a row that is gone.
        for (const [list, broken] of [[bulk.slice(0, 3).map(id => ({inventoryId: id, quantity: 2})), [bulk[1]]],
          [bulk.slice(0, 4).map(id => ({inventoryId: id, quantity: 2})), [bulk[1], bulk[2]]],
          [[{inventoryId: bulk[0], quantity: 1}, {inventoryId: 999999, quantity: 1}], null]]) {
          const setup = async (raw) => {
            const rows = await ho.buildRequest(raw, identifier, {requestId, status: 'Pending', items: list, borrowDate, returnDate, userId});
            if (broken) await raw.query(`UPDATE ${s}.inventory SET reserved_quantity = 1 WHERE id = ANY($1::bigint[])`, [broken]);
            return rows;
          };
          const o = await run(pool, identifier, setup, (cl, rows) => baseline.originalReleaseReservedItems(cl, rows, message), []);
          const a = await run(pool, identifier, setup, (cl, rows) => releaseReservedItems(cl, rows, message), []);
          assert.ok(o.error, 'fixture: the original fails'); assert.equal(a.error, o.error);
          if (broken) assert.match(o.error, new RegExp(`'${broken[0]}'`));
        }
      });

      await t.test(`${state}: row locks are taken in id order, and a change committed during the wait counts`, async () => {
        const low = bulk[0]; const others = bulk.slice(1, 10);
        const lineup = [...others].reverse().map((id) => ({inventoryId: id, quantity: 1})).concat([{inventoryId: low, quantity: 2}]);
        for (const [name, start] of [
          ['give back', (cl, rows) => releaseReservedItems(cl, rows, (id) => `short ${id}`)],
          ['release', (cl, rows) => applyStatusInventory(cl, {requestId, request: {status: 'Approved', user_id: userId}, nextStatus: 'Borrowed', items: rows,
            scannedAssets: [], consumedAssetIds: new Set(), releaseReturnDate: returnDate, userId: staffId})],
        ]) {
          const holder = await ho.benchClient(pool, identifier);
          const worker = await ho.benchClient(pool, identifier);
          try {
            // The request is committed first so both sessions see it; it is removed at the end.
            const status = name === 'release' ? 'Approved' : 'Pending';
            await worker.raw.query('BEGIN');
            const rows = await ho.buildRequest(worker.raw, identifier, {requestId, status, items: lineup, borrowDate, returnDate, userId});
            await worker.raw.query('COMMIT');
            // Edit the lowest id's row again so its newest version sits after the others in the table,
            // as edits leave rows on a live table: a statement that locked in scan order would reach it last.
            await admin.query(`UPDATE ${s}.inventory SET updated_at = now() WHERE id = $1`, [low]);
            const startReserved = Number((await admin.query(`SELECT reserved_quantity FROM ${s}.inventory WHERE id = $1`, [low])).rows[0].reserved_quantity);
            await holder.raw.query('BEGIN');
            await holder.raw.query(`UPDATE ${s}.inventory SET reserved_quantity = reserved_quantity + 5 WHERE id = $1`, [low]);
            await worker.raw.query('BEGIN');
            const pid = (await worker.raw.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
            const pending = start(worker, rows).then(() => null, (e) => e);
            assert.equal(await waitUntilBlocked(admin, pid), true, `${name}: waits for the lower id`);
            // Had it locked any higher id first, this would fail: the two would be deadlocked.
            await holder.raw.query(`SELECT id FROM ${s}.inventory WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE NOWAIT`, [others]);
            await holder.raw.query('COMMIT');
            assert.equal(await pending, null, `${name}: completes`);
            const after = Number((await worker.raw.query(`SELECT reserved_quantity FROM ${s}.inventory WHERE id = $1`, [low])).rows[0].reserved_quantity);
            assert.equal(after, startReserved + 5 - 2, `${name}: the other session's +5 is kept`);
            await worker.raw.query('ROLLBACK');
          } finally {
            await holder.raw.query('ROLLBACK').catch(() => {}); await worker.raw.query('ROLLBACK').catch(() => {});
            await holder.release(); await worker.release();
            await admin.query(`UPDATE ${s}.inventory SET reserved_quantity = reserved_quantity - 5 - $2::integer, quantity = quantity - 100000 WHERE id = $1`, [low, 2]);
            await admin.query(`UPDATE ${s}.inventory SET reserved_quantity = reserved_quantity - 1, quantity = quantity - 100000 WHERE id = ANY($1::bigint[])`, [others]);
            await admin.query(`DELETE FROM ${s}.borrow_request_items WHERE request_id = $1`, [requestId]);
            await admin.query(`DELETE FROM ${s}.borrow_requests WHERE id = $1`, [requestId]);
          }
        }
      });
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await admin.end();
  }
});
