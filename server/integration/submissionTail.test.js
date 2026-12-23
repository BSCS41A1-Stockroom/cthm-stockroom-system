"use strict";
// Round 12 (2026-12-23): a valid submission's writes in two statements (persistSubmission in
// controllers/borrowController.js) commit what the original seven statements
// (benchmarks/submissionTailBaseline.js) committed, on the benchmark schema with the live
// definitions of the tables a submission writes (submissionTailSupport.js), under the live indexes
// and with migrations 050-052:
//   - the same request row returned and stored, signature, authorization, items (in submission
//     order), reservations, notices and audit entry (ids included; now() and the random review
//     token compared as markers), for 1, 2, 3 and 10 items, an item listed twice, no signature,
//     and a reschedule (replaces_request_id);
//   - the low-stock trigger's notices, fired by the reservation, before the submission's notices;
//   - 2 statements (the original: 7, or 6 without a signature);
//   - the same error (message, code, constraint, detail) and nothing written when the academic
//     assignment trigger refuses the request or an item does not exist.
// Run: npm run test:sql:submission
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const ao = require('../benchmarks/actionOverheadSupport');
const st = require('../benchmarks/submissionTailSupport');
const baseline = require('../benchmarks/submissionTailBaseline');
const {persistSubmission} = require('../controllers/borrowController');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;

test('round 12 submission writes what the seven-statement submission wrote', {skip}, async (t) => {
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
    await st.prepareSubmissionTables(admin, identifier);
    pool = new Pool({...config, max: 2});
    const base = await st.sequenceBase(admin, identifier);

    // One tail in a transaction that is rolled back: the inventory rows locked first (as
    // loadValidationContext locks them), then the tail, counted, then what it wrote.
    async function tail(variant, input, {before} = {}) {
      await st.resetSequences(admin, identifier, base);
      const client = await ao.benchClient(pool, identifier);
      const inventoryIds = [...new Set(input.request.items.map(i => i.inventoryId))];
      const out = {error: null, snapshot: null, statements: 0};
      try {
        await client.raw.query('BEGIN');
        await client.raw.query('SELECT id FROM inventory WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [inventoryIds]);
        if (before) await before(client.raw);
        const start = client.run.statements;
        let saved = null;
        try {
          saved = await (variant === 'original' ? baseline.originalPersistSubmission : persistSubmission)(client, input.request, input.options, input.borrowerSignature);
        } catch (e) {
          out.error = {message: e.message, code: e.code, constraint: e.constraint ?? null, detail: e.detail ?? null};
        }
        out.statements = client.run.statements - start;
        if (!out.error) out.snapshot = await st.submissionSnapshot(client.raw, identifier, base, saved, inventoryIds);
      } finally {
        await client.raw.query('ROLLBACK');
        await client.release();
      }
      return out;
    }
    async function same(name, input, {before, originalStatements} = {}) {
      const original = await tail('original', input, {before});
      const app = await tail('app', input, {before});
      assert.deepEqual(app.error, original.error, `${name}: error`);
      assert.deepEqual(app.snapshot, original.snapshot, `${name}: rows written`);
      if (!original.error) {
        assert.equal(original.statements, originalStatements ?? (input.borrowerSignature ? 7 : 6), `${name}: original statements`);
        assert.equal(app.statements, 2, `${name}: round 12 statements`);
      }
      return {original, app};
    }
    const bulk = (n) => Array.from({length: n}, (_, i) => [i + 1 + Math.floor(i / 9), 1]); // skips the serialized ids 10, 20, ...

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await st.submissionIndexes(admin, identifier);

      await t.test(`${state}: 1, 2, 3 and 10 items`, async () => {
        for (const n of [1, 2, 3, 10]) {
          const input = await st.submissionInput(admin, identifier, {k: n, items: bulk(n)});
          const {original} = await same(`${n} items`, input);
          const w = original.snapshot;
          assert.equal(w.requests.length, 1);
          assert.equal(w.items.length, n);
          assert.equal(w.signatures.length, 1);
          assert.equal(w.authorizations[0].row.status, 'awaiting');
          assert.equal(w.authorizations[0].row.review_token, 'TOKEN');
          assert.equal(w.returned.authorization_token, 'TOKEN');
          assert.equal(w.requests[0].row.professor_section_assignment_id != null, true, 'the trigger set the assignment');
          assert.equal(w.notifications.length, 1 + 2, 'the professor and both admins');
          assert.equal(w.audit.length, 1);
          assert.deepEqual(w.audit[0].new_values.items, input.request.items);
          assert.equal(w.audit[0].new_values.created_at, 'NOW');
        }
      });

      await t.test(`${state}: an item listed twice, quantities above one`, async () => {
        const input = await st.submissionInput(admin, identifier, {k: 11, items: [[4, 2], [2, 1], [4, 3]]});
        const before = (client) => client.query('UPDATE inventory SET reserved_quantity = 0 WHERE id IN (2, 4)');
        const {original} = await same('repeated item', input, {before});
        assert.deepEqual(original.snapshot.items.map(i => [i.inventory_id, i.quantity]), [['4', 2], ['2', 1], ['4', 3]]);
        assert.deepEqual(original.snapshot.inventory.map(r => [r.id, r.reserved_quantity]), [['2', 1], ['4', 5]]);
      });

      await t.test(`${state}: no signature, and a reschedule`, async () => {
        const unsigned = await st.submissionInput(admin, identifier, {k: 12, items: bulk(2), signature: false});
        const {original} = await same('no signature', unsigned);
        assert.equal(original.snapshot.signatures.length, 0);
        const [{id}] = (await admin.query(`SELECT min(id)::text AS id FROM ${s}.borrow_requests r WHERE status = 'Pending'
          AND NOT EXISTS (SELECT 1 FROM ${s}.borrow_requests x WHERE x.replaces_request_id = r.id)`)).rows;
        const replacement = await st.submissionInput(admin, identifier, {k: 13, items: bulk(1), replacesRequestId: id});
        const r = await same('reschedule', replacement);
        assert.equal(r.original.snapshot.requests[0].row.replaces_request_id, Number(id));
      });

      await t.test(`${state}: the low-stock trigger's notices come first`, async () => {
        const input = await st.submissionInput(admin, identifier, {k: 14, items: [[3, 1]]});
        const before = (client) => client.query(`UPDATE inventory SET quantity = 6, additional_qty = 0, replaces = 0, missing = 0, breakage = 0,
          defective = 0, total_loss = 0, reserved_quantity = 0, borrowed_quantity = 0, low_stock_threshold = 5 WHERE id = 3`);
        const {original} = await same('low stock', input, {before});
        const types = original.snapshot.notifications.map(n => n.type);
        const lowStock = types.filter(type => type === 'low_inventory').length;
        assert.ok(lowStock > 0, 'the trigger fired');
        assert.deepEqual(types, [...Array(lowStock).fill('low_inventory'), 'borrowing_submitted', 'borrowing_submitted', 'borrowing_submitted']);
      });

      await t.test(`${state}: the same error and nothing written`, async () => {
        const unassigned = await st.submissionInput(admin, identifier, {k: 15, items: bulk(1), professorK: 1});
        const a = await same('professor without the section', unassigned);
        assert.match(a.original.error.message, /active assignment/);
        assert.equal(a.original.statements, 1);
        assert.equal(a.app.statements, 1);
        const missing = await st.submissionInput(admin, identifier, {k: 16, items: [[999999, 1]]});
        const b = await same('unknown item', missing);
        assert.equal(b.original.error.constraint, 'borrow_request_items_inventory_id_fkey');
        assert.equal(b.original.statements, 4);
        assert.equal(b.app.statements, 1);
      });
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA ${identifier} CASCADE`).catch(() => {});
    await admin.end();
  }
});
