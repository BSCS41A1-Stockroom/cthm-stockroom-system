"use strict";
// Round 9 (2026-12-23): the round 9 return-path code does what the original code did
// (benchmarks/returnPathBaseline.js), on the benchmark schema with the live inventory triggers:
//   - recording a return's items writes the same return lines (in the same order), counters,
//     accountability cases, audit entries and notices, updates the same running totals, and fails
//     on the same item, in 2 statements instead of 2 per item (one item: unchanged); since
//     round 13 each case's audit entry and notice go as one statement (2 per case, not 3);
//   - archiving the borrower's form stores the same document under the same version and filename,
//     in 3 statements instead of 4, and still numbers versions correctly when another transaction
//     archives the same request at the same time.
// Run: npm run test:sql:return
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const PizZip = require('pizzip');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const rp = require('../benchmarks/returnPathSupport');
const baseline = require('../benchmarks/returnPathBaseline');
const {recordReturnItems} = require('../controllers/borrowController');
const {archiveBorrowingDocument} = require('../utils/borrowingDocumentArchive');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
// The entries of a .docx (zip): name -> SHA-256 of the bytes. Zip headers carry the time the file
// was generated, so two documents are compared by their entries, not their bytes.
const entries = (buffer) => { const zip = new PizZip(buffer); return Object.fromEntries(Object.keys(zip.files).sort().map(name => [name, sha(Buffer.from(zip.files[name].asUint8Array()))])); };

async function waitUntilBlocked(admin, pid) {
  for (let i = 0; i < 100; i++) {
    const row = (await admin.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1', [pid])).rows[0];
    if (row?.wait_event_type === 'Lock') return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return false;
}

test('round 9 return-path code writes what the original code did', {skip}, async (t) => {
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
    await rp.prepareReturnTables(admin, identifier);
    pool = new Pool({...config, max: 3});
    const base = Number((await admin.query(`SELECT max(id) + 1000 AS id FROM ${s}.borrow_requests`)).rows[0].id);
    const userId = (await admin.query(`SELECT user_id FROM ${s}.profiles WHERE role = 'student' ORDER BY user_id LIMIT 1`)).rows[0].user_id;
    const staff = (await admin.query(`SELECT user_id AS id, full_name, role FROM ${s}.profiles WHERE role = 'staff' ORDER BY user_id LIMIT 1`)).rows[0];
    const user = {id: staff.id, email: 'staff@example.test', full_name: staff.full_name, role: 'staff'};
    const bulk = (await admin.query(`SELECT id FROM ${s}.inventory WHERE tracking_type = 'bulk' ORDER BY id LIMIT 12`)).rows.map(r => Number(r.id));
    const args = (requestId, k) => ({requestId, userId, staffId: staff.id, borrowDate: anchor, returnDate: addDays(anchor, 2),
      items: bulk.slice(0, k).map((id, i) => ({inventoryId: id, quantity: 2 + (i % 3)}))});

    // One run on its own connection: untimed setup, the code, what it wrote; rolled back.
    async function runReturn(variant, k, submitted, {short = [], existingCase = null, previous = []} = {}) {
      const client = await rp.benchClient(pool, identifier);
      const a = args(base + 1, k);
      try {
        await client.raw.query('BEGIN');
        await rp.buildRequest(client.raw, identifier, {...a, status: 'Borrowed'});
        for (const id of short) await client.raw.query(`UPDATE ${s}.inventory SET borrowed_quantity = 0 WHERE id = $1`, [id]);
        if (existingCase) await client.raw.query(`INSERT INTO ${s}.accountability_cases (request_id, return_id, inventory_id, incident_type, affected_quantity, description)
          VALUES ($1, 777, $2, $3, 1, 'Earlier report')`, [a.requestId, existingCase.inventoryId, existingCase.type]);
        const before = await rp.marks(client.raw, identifier);
        const map = new Map(previous);
        const call = {requestId: a.requestId, returnId: 777, request: {user_id: userId}, user, items: submitted, previous: map};
        client.run.statements = 0;
        let error = null;
        try { await (variant === 'original' ? baseline.originalRecordReturnItems(client, call) : recordReturnItems(client, call)); } catch (e) { error = e.message; }
        const statements = client.run.statements;
        const written = error ? null : await rp.returnSnapshot(client.raw, identifier, before, bulk.slice(0, Math.max(k, 3)));
        return {error, statements, written, previous: [...map.entries()]};
      } finally { await client.raw.query('ROLLBACK').catch(() => {}); await client.release(); }
    }
    const good = (k, order = null) => (order ?? bulk.slice(0, k)).map((id) => ({inventoryId: id, goodQuantity: 2 + (bulk.indexOf(id) % 3), damagedQuantity: 0, missingQuantity: 0, conditionNote: ''}));
    async function sameReturn(name, k, submitted, options, expected) {
      const original = await runReturn('original', k, submitted, options);
      const app = await runReturn('app', k, submitted, options);
      assert.equal(app.error, original.error, `${name}: error`);
      assert.deepEqual(app.written, original.written, `${name}: rows written`);
      // On an error the handler rolls back and never reads the running totals again.
      if (!original.error) assert.deepEqual(app.previous, original.previous, `${name}: running totals`);
      if (expected) assert.deepEqual([original.statements, app.statements], expected, `${name}: statements` + (original.error ? ` (${original.error})` : ''));
      return original;
    }

    async function runArchive(variant, k, {priorArchives = 3, requestId = base + 2, missing = false, returned = false} = {}) {
      const client = await rp.benchClient(pool, identifier);
      try {
        await client.raw.query('BEGIN');
        if (!missing) {
          await rp.buildArchivedRequest(client.raw, identifier, args(requestId, k), {priorArchives});
          if (returned) await client.raw.query(`INSERT INTO ${s}.borrowing_return_items (return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, condition_note)
            VALUES (1, $1, $2, 1, 1, 0, 'Cracked handle'), (2, $1, $2, 1, 0, 0, '  '), (3, $1, $3, 2, 0, 0, NULL), (4, $1, $3, 0, 0, 1, 'Lost on the way')`, [requestId, bulk[0], bulk[1]]);
        }
        client.run.statements = 0;
        let result = null; let error = null;
        const call = {requestId, state: 'finalized', actorId: staff.id};
        try { result = await (variant === 'original' ? baseline.originalArchiveBorrowingDocument(client, call) : archiveBorrowingDocument(client, call)); } catch (e) { error = e.message; }
        const statements = client.run.statements;
        let stored = null;
        if (result) {
          const row = (await client.raw.query(`SELECT request_id::text, version, document_state, filename, mime_type, content, sha256, created_by, created_at = now() AS created_now
            FROM ${s}.borrowing_document_archives WHERE id = $1`, [result.id])).rows[0];
          assert.equal(row.sha256, sha(row.content), `${variant}: stored hash is the content's`);
          const {content, sha256, ...rest} = row;
          const {id, created_at, sha256: returnedSha, ...returned} = result;
          assert.equal(returnedSha, sha256);
          stored = {row: rest, returned, entries: entries(content)};
        }
        return {error, statements, stored};
      } finally { await client.raw.query('ROLLBACK').catch(() => {}); await client.release(); }
    }

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await rp.createReturnIndexes(admin, identifier);
      await rp.vacuumReturnTables(admin, identifier);

      await t.test(`${state}: recording a return's items writes the same rows in 2 statements`, async () => {
        await sameReturn('one item', 1, good(1), {}, [2, 2]);
        await sameReturn('two items', 2, good(2), {}, [4, 2]);
        const ten = await sameReturn('ten items', 10, good(10), {}, [20, 2]);
        assert.equal(ten.written.returnItems.length, 10, 'fixture: ten lines');
        // Submitted out of id order, one item partly returned, with units already accounted for.
        const order = [bulk[2], bulk[0], bulk[1]];
        const partial = good(3, order).map((item, i) => i === 1 ? {...item, goodQuantity: 1} : item);
        const outOfOrder = await sameReturn('out of id order, partial', 3, partial, {previous: [[String(bulk[1]), 1]]}, [6, 2]);
        assert.deepEqual(outOfOrder.written.returnItems.map(r => Number(r.inventory_id)), order, 'fixture: lines in submission order');
        // Damaged and missing units: cases, their audit entries and notices, in the same order.
        const incidents = [
          {inventoryId: bulk[0], goodQuantity: 1, damagedQuantity: 1, missingQuantity: 0, conditionNote: 'Cracked handle'},
          {inventoryId: bulk[1], goodQuantity: 1, damagedQuantity: 1, missingQuantity: 1, conditionNote: 'One lost, one bent'},
          {inventoryId: bulk[2], goodQuantity: 4, damagedQuantity: 0, missingQuantity: 0, conditionNote: ''},
        ];
        const cases = await sameReturn('damaged and missing', 3, incidents, {}, [6 + 9, 2 + 6]);
        assert.equal(cases.written.cases.length, 3, 'fixture: three cases');
        assert.equal(cases.written.notifications.length, 3, 'fixture: three notices');
        // A case already recorded for this return and item is skipped (ON CONFLICT DO NOTHING).
        const skipped = await sameReturn('existing case', 3, incidents, {existingCase: {inventoryId: bulk[1], type: 'missing'}}, [6 + 7, 2 + 5]);
        assert.equal(skipped.written.cases.length, 2, 'fixture: one case skipped');
      });

      await t.test(`${state}: a return fails on the same item when its counters are short`, async () => {
        const one = await sameReturn('one item short', 1, good(1), {short: [bulk[0]]});
        assert.match(one.error, new RegExp(`item '${bulk[0]}'`));
        const second = await sameReturn('second item short', 3, good(3), {short: [bulk[1]]});
        assert.match(second.error, new RegExp(`item '${bulk[1]}'`));
        const two = await sameReturn('second and third short', 3, good(3), {short: [bulk[2], bulk[1]]});
        assert.match(two.error, new RegExp(`item '${bulk[1]}'`), 'the first short item in submission order');
        const order = await sameReturn('short, out of id order', 3, good(3, [bulk[2], bulk[0], bulk[1]]), {short: [bulk[1], bulk[2]]});
        assert.match(order.error, new RegExp(`item '${bulk[2]}'`), 'first in submission order, not in id order');
      });

      await t.test(`${state}: archiving stores the same document in 3 statements`, async () => {
        for (const [name, k, options] of [['no earlier version', 1, {priorArchives: 0}], ['three earlier versions', 3, {priorArchives: 3}],
          ['ten items, returns with notes', 10, {priorArchives: 1, returned: true}]]) {
          const original = await runArchive('original', k, options);
          const app = await runArchive('app', k, options);
          assert.equal(app.error, original.error, `${name}: error`);
          assert.deepEqual(app.stored, original.stored, `${name}: stored document`);
          assert.equal(original.stored.row.version, options.priorArchives + 1, `${name}: next version`);
          assert.deepEqual([original.statements, app.statements], [4, 3], `${name}: statements`);
        }
        const original = await runArchive('original', 1, {missing: true, requestId: base + 99});
        const app = await runArchive('app', 1, {missing: true, requestId: base + 99});
        assert.ok(original.error, 'fixture: a missing request fails');
        assert.equal(app.error, original.error, 'missing request: same error');
      });

      await t.test(`${state}: an archive that waits for another one still takes the next version`, async () => {
        // The request is committed so that two sessions see it; each variant gets its own request.
        for (const [variant, archive] of [['original', baseline.originalArchiveBorrowingDocument], ['app', archiveBorrowingDocument]]) {
          const requestId = base + (state === 'current' ? 200 : 300) + (variant === 'app' ? 1 : 0);
          await admin.query('BEGIN');
          await rp.buildArchivedRequest(admin, identifier, args(requestId, 2), {priorArchives: 2});
          await admin.query('COMMIT');
          const holder = await rp.benchClient(pool, identifier);
          const waiter = await rp.benchClient(pool, identifier);
          try {
            await holder.raw.query('BEGIN');
            const first = await archive(holder, {requestId, state: 'released', actorId: staff.id});
            assert.equal(first.version, 3);
            await waiter.raw.query('BEGIN');
            const pid = (await waiter.raw.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
            const pending = archive(waiter, {requestId, state: 'finalized', actorId: staff.id}).then(r => r, e => e);
            assert.ok(await waitUntilBlocked(admin, pid), `${variant}: the second archive waits for the first`);
            await holder.raw.query('COMMIT');
            const second = await pending;
            assert.ok(!(second instanceof Error), `${variant}: ${second?.message}`);
            assert.equal(second.version, 4, `${variant}: the second archive sees the committed version`);
          } finally {
            await holder.raw.query('ROLLBACK').catch(() => {}); await waiter.raw.query('ROLLBACK').catch(() => {});
            await holder.release(); await waiter.release();
          }
        }
      });
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
