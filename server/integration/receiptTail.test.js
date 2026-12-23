"use strict";
// Round 14 (2026-12-23): a release's and a return's calendar writes and receipt with its audit
// entry, in fewer statements (utils/borrowingCalendar.js, utils/transactionReceipt.js), write what
// the originals wrote (benchmarks/receiptTailBaseline.js, commit c977f13), on the benchmark schema
// with the live definitions of the tables involved (benchmarks/receiptTailSupport.js), under the
// live indexes and with migrations 050-052:
//   - a release, a complete and a partial return, with 1 and 5 items: the same calendar rows (ids
//     included), the same receipt (number, snapshot; the random verification code checked for its
//     form), the same audit row, the same receipt returned; statements 4 -> 2, 4 -> 2, 3 -> 2;
//   - a release whose return deadline already exists (a conflict on both rows): the borrowing row
//     takes the new title, date and description, the deadline only the new date, as before;
//   - a receipt that already exists: nothing inserted, the existing one read and the audit entry
//     written as before;
//   - the same error for an actor without a profile (the receipt's created_by is checked first, as
//     before) and for a request that does not exist (its calendar row is refused first).
// Run: npm run test:sql:receipttail
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const ao = require('../benchmarks/actionOverheadSupport');
const rt = require('../benchmarks/receiptTailSupport');
const {tail, WORKLOADS} = require('../benchmarks/receiptTail');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;

test('round 14 receipts and calendar writes in fewer statements write what the originals wrote', {skip}, async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  await admin.connect();
  let pool;
  try {
    await support.createSchema(admin, identifier);
    await support.loadAppDataset(admin, identifier, 3000);
    await rt.prepareReceiptTables(admin, identifier);
    pool = new Pool({...config, max: 2});
    const base = await rt.sequenceBase(admin, identifier);
    const requestId = await rt.chooseRequest(admin, identifier);
    const s = identifier;

    // One run in a rolled-back transaction: prepared (untimed), then before(raw, run) for any extra
    // rows, then the version's statements, counted; what it wrote, or the error it raised.
    async function run(variant, workload, {before = null, change = (r) => r} = {}) {
      await rt.resetSequences(admin, identifier, base);
      const client = await ao.benchClient(pool, identifier);
      const out = {error: null, written: null, returned: null, statements: 0};
      try {
        await client.raw.query('BEGIN');
        const prepared = change(await rt.prepareRun(client.raw, identifier, {requestId, kind: workload.kind, k: workload.k}));
        if (before) await before(client.raw, prepared);
        const start = client.run.statements;
        try {
          const receipt = await tail(variant, prepared)(client);
          out.returned = JSON.parse(JSON.stringify({...receipt, created_at: undefined, verification_code: undefined}));
        } catch (e) {
          out.error = {name: e.name, message: e.message, code: e.code ?? null, constraint: e.constraint ?? null, detail: e.detail ?? null};
        }
        out.statements = client.run.statements - start;
        if (!out.error) out.written = await rt.written(client.raw, identifier, base, prepared.requestId);
      } finally {
        await client.raw.query('ROLLBACK');
        await client.release();
      }
      return out;
    }
    async function same(name, workload, options) {
      const original = await run('original', workload, options);
      const app = await run('app', workload, options);
      assert.deepEqual(app.error, original.error, `${name}: error`);
      assert.deepEqual(app.written, original.written, `${name}: rows written`);
      assert.deepEqual(app.returned, original.returned, `${name}: receipt returned`);
      return {original, app};
    }

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await rt.receiptIndexes(admin, identifier);

      await t.test(`${state}: releases and returns, 1 and 5 items`, async () => {
        for (const [key, workload] of Object.entries(WORKLOADS).filter(([, w]) => !w.control)) {
          const {original, app} = await same(key, workload);
          const w = original.written;
          assert.equal(w.receipts.length, 1, `${key}: one receipt`);
          assert.ok(w.receipts[0].code_ok && w.receipts[0].created_now, `${key}: receipt defaults`);
          assert.equal(w.receipts[0].row.receipt_type, workload.kind === 'release' ? 'claim' : 'return');
          assert.equal(w.receipts[0].row.snapshot.items.length, workload.k, `${key}: snapshot lists the items`);
          assert.equal(w.audit.length, 1);
          assert.equal(w.audit[0].action, 'transaction_receipt_created');
          assert.equal(w.audit[0].entity_id, w.receipts[0].row.id.toString());
          assert.equal(w.audit[0].new_values.receiptNumber, w.receipts[0].row.receipt_number);
          const types = w.calendar.map((e) => e.row.event_type);
          if (workload.kind === 'release') assert.deepEqual(types, ['borrowing', 'return_due']);
          if (workload.kind === 'return-complete') assert.deepEqual(types, ['borrowing', 'return_completed']);
          if (workload.kind === 'return-partial') assert.deepEqual(types, ['borrowing', 'return_due', 'return_partial']);
          assert.deepEqual([original.statements, app.statements], workload.kind === 'return-partial' ? [3, 2] : [4, 2], `${key}: statements`);
        }
      });

      await t.test(`${state}: a release whose borrowing and deadline rows both exist`, async () => {
        const before = (raw, r) => raw.query(`INSERT INTO ${s}.calendar_events (title, event_date, event_type, description, borrow_request_id)
          VALUES ('Old deadline', '2027-01-10', 'return_due', 'Old description', $1)`, [r.requestId]);
        const {original} = await same('both rows exist', WORKLOADS['release-1'], {before});
        const deadline = original.written.calendar.find((e) => e.row.event_type === 'return_due');
        assert.equal(deadline.row.title, 'Old deadline');
        assert.equal(deadline.row.description, 'Old description');
        assert.equal(deadline.row.event_date, '2027-01-15');
        assert.equal(deadline.updated_now, true);
        const borrowing = original.written.calendar.find((e) => e.row.event_type === 'borrowing');
        assert.match(borrowing.row.title, /^Borrowed: BR-/);
      });

      await t.test(`${state}: a receipt that already exists`, async () => {
        const before = (raw, r) => raw.query(`INSERT INTO ${s}.transaction_receipts (receipt_type, request_id, created_by, snapshot)
          VALUES ('claim', $1, $2, '{"existing": true}')`, [r.requestId, rt.people.staff.id]);
        const {original, app} = await same('existing receipt', WORKLOADS['release-1'], {before});
        assert.deepEqual(original.returned.snapshot, {existing: true});
        assert.equal(original.written.audit.length, 1);
        assert.deepEqual([original.statements, app.statements], [5, 4]);
      });

      await t.test(`${state}: the same errors`, async () => {
        const ghost = {...rt.people.staff, id: '00000000-0000-4000-8000-00000000beef'};
        const actor = await same('actor without a profile', WORKLOADS['release-1'], {change: (r) => ({...r, actor: ghost})});
        assert.equal(actor.original.error.constraint, 'transaction_receipts_created_by_fkey');
        const returned = await same('actor without a profile, return', WORKLOADS['complete-1'], {change: (r) => ({...r, actor: ghost})});
        assert.equal(returned.original.error.constraint, 'transaction_receipts_created_by_fkey');
        const missing = await same('no such request', WORKLOADS['release-1'], {change: (r) => ({...r, requestId: '999999999'})});
        assert.equal(missing.original.error.constraint, 'calendar_events_borrow_request_id_fkey');
      });
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA ${identifier} CASCADE`).catch(() => {});
    await admin.end();
  }
});
