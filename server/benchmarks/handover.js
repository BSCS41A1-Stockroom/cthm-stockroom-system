"use strict";
// 2026-12-23 (round 8): handing items over and giving reservations back, round trips per action.
// Four pieces of code timed in the original form (handoverBaseline.js, commit 05ef765) and the
// round 8 form, called exactly as the app calls them, through one pooled connection, for a
// request of K items (SQL_BENCHMARK_ITEMS, default 1,2,3,10):
//   release:     a staff release (Approved -> Borrowed), the inventory part of
//                updateBorrowRequestStatus: per item a row lock, the commitment query and a
//                counter UPDATE (3K statements), against one lock, one multi-item commitment query
//                and one UPDATE (3). One item runs the original three statements;
//   rejection:   a staff rejection after approval (Approved -> Rejected): per item a lock and an
//                UPDATE (2K), against 2;
//   giveBack:    giving the reserved units back (cancel, withdraw, professor rejection,
//                reschedule, expiry): one UPDATE per item (K), against one statement;
//   commitments: the commitment check alone, read-only: K single-item queries against one
//                multi-item query (utils/peakDemandQueries.js byInventory).
// Each run is BEGIN -> the request built (untimed: its row, its item rows, its units reserved and
// enough stock to release) -> the timed call -> what it wrote checked on the first run ->
// ROLLBACK, so every run starts from the same rows; written tables are vacuumed between runs,
// outside the timing. Run under the live indexes and with migrations 050-052.
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/handover.js (disposable TEST_DATABASE_URL and
// SQL_BENCHMARK_ALLOW_DISPOSABLE=yes). Optional: SQL_BENCHMARK_SIZE (100000),
// SQL_BENCHMARK_REPETITIONS (30), SQL_BENCHMARK_WARMUPS (5).
require('dotenv').config({quiet: true});
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {Client, Pool} = require('pg');
const {databaseConfig, random, summarize} = require('./commitmentSupport');
const support = require('./appQuerySupport');
const ho = require('./handoverSupport');
const baseline = require('./handoverBaseline');
const {applyStatusInventory} = require('../controllers/borrowController');
const {releaseReservedItems} = require('../utils/reservations');
const {loadInventoryCommitment, loadInventoryCommitments} = require('../utils/inventoryCommitments');

const inconsistent = (id) => `Inventory counters are inconsistent for item '${id}'.`;
const statusArgs = (a, rows, nextStatus) => ({requestId: a.requestId, request: {status: 'Approved', user_id: a.userId}, nextStatus, items: rows,
  scannedAssets: [], consumedAssetIds: new Set(), releaseReturnDate: a.returnDate, userId: a.staffId});
const steps = {
  release: {status: 'Approved', original: (c, a, rows) => baseline.originalStatusInventoryLoop(c, statusArgs(a, rows, 'Borrowed')),
    app: (c, a, rows) => applyStatusInventory(c, statusArgs(a, rows, 'Borrowed'))},
  rejection: {status: 'Approved', original: (c, a, rows) => baseline.originalStatusInventoryLoop(c, statusArgs(a, rows, 'Rejected')),
    app: (c, a, rows) => applyStatusInventory(c, statusArgs(a, rows, 'Rejected'))},
  giveBack: {status: 'Pending', original: (c, a, rows) => baseline.originalReleaseReservedItems(c, rows, inconsistent),
    app: (c, a, rows) => releaseReservedItems(c, rows, inconsistent)},
  commitments: {status: 'Approved',
    original: async (c, a, rows) => { const out = []; for (const row of rows) out.push([String(row.inventory_id), await loadInventoryCommitment(c, row.inventory_id, a.requestId)]); return out; },
    app: async (c, a, rows) => [...(await loadInventoryCommitments(c, rows.map(row => row.inventory_id), a.requestId)).entries()]},
};
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const list = (value, fallback, max) => (value || fallback).split(',').map(v => integer(v, 1, 1, max));

// One run: BEGIN, untimed request setup, the timed call, an optional check of what it did, ROLLBACK.
async function once(pool, identifier, step, variant, args, capture = false) {
  const client = await ho.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    const rows = await ho.buildRequest(client.raw, identifier, {...args, status: steps[step].status});
    const before = capture ? await ho.marks(client.raw, identifier) : null;
    client.run.statements = 0;
    const started = performance.now();
    const result = await steps[step][variant](client, args, rows);
    const ms = performance.now() - started;
    const statements = client.run.statements;
    let check = null;
    if (capture) check = {result: result ?? null, written: await ho.handoverSnapshot(client.raw, identifier, before, args.items.map(i => i.inventoryId))};
    await client.raw.query('ROLLBACK');
    return {ms, statements, check};
  } catch (error) { await client.raw.query('ROLLBACK').catch(() => {}); throw error; }
  finally { await client.release(); }
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const itemCounts = list(process.env.SQL_BENCHMARK_ITEMS, '1,2,3,10', 100);
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261223);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `handover-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/handover.js', 'benchmarks/handoverSupport.js', 'benchmarks/handoverBaseline.js', 'benchmarks/borrowWritePathSupport.js',
    'benchmarks/appQuerySupport.js', 'utils/reservations.js', 'utils/inventoryCommitments.js', 'utils/peakDemandQueries.js',
    'controllers/borrowController.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, itemCounts, repetitions, warmups, orderSeed: 20261223,
    design: '{original per-item code, round 8 set-based code} x {live indexes, + migrations 050-052} x {release, rejection, give back, commitment check} x {K items}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of the call (inside an open transaction; BEGIN, request setup and ROLLBACK untimed) on one pooled connection; statements counted per run; no EXPLAIN',
    repetitionRule: 'runs taking 1-5 s: at most 10 timed runs and 2 warm-ups; over 5 s: 3 runs and 1 warm-up',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency); ROLLBACK instead of COMMIT, so the commit (one per action in both versions) is not timed; bulk items only (the live database has no serialized assets; their per-asset statements are unchanged); one session, so waiting on another session\'s row locks is not measured.'};
  const save = () => fs.writeFileSync(file, JSON.stringify(report, null, 1) + '\n');
  save();
  const client = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  let created = false;
  let pool;
  try {
    await client.connect();
    await client.query("SET statement_timeout='600s'");
    await support.createSchema(client, identifier); created = true; report.schema = schema;
    report.dataset = {size, ...await support.loadAppDataset(client, identifier, size)};
    await ho.prepareHandoverTables(client, identifier);
    const anchor = report.dataset.anchor;
    const s = identifier;
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);

    // Inputs, fixed for the whole run: the first bulk items by id, and a request id past the data.
    const bulk = (await client.query(`SELECT id FROM ${s}.inventory WHERE tracking_type = 'bulk' ORDER BY id LIMIT 100`)).rows.map(r => Number(r.id));
    const requestId = Number((await client.query(`SELECT max(id) + 1 AS id FROM ${s}.borrow_requests`)).rows[0].id);
    const userId = (await client.query(`SELECT user_id FROM ${s}.profiles WHERE role = 'student' ORDER BY user_id LIMIT 1`)).rows[0].user_id;
    const staffId = (await client.query(`SELECT user_id FROM ${s}.profiles WHERE role = 'staff' ORDER BY user_id LIMIT 1`)).rows[0].user_id;
    const returnDate = new Date(Date.parse(anchor + 'T00:00:00Z') + 2 * 86400000).toISOString().slice(0, 10);
    const args = (k) => ({requestId, userId, staffId, borrowDate: anchor, returnDate,
      items: bulk.slice(0, k).map((id, i) => ({inventoryId: id, quantity: 1 + (i % 3)}))});
    const lines = (await client.query(`SELECT inventory_id::text, count(*)::int AS request_lines FROM ${s}.borrow_request_items
      WHERE inventory_id = ANY($1::bigint[]) GROUP BY inventory_id ORDER BY inventory_id`, [bulk.slice(0, Math.max(...itemCounts))])).rows;
    report.inputs = {inventoryIds: bulk.slice(0, Math.max(...itemCounts)), requestLinesPerItem: lines, requestId, borrowDate: anchor, returnDate};
    save();

    let state = null;
    const measure = async (step, k) => {
      const a = args(k);
      const entry = {state, step, items: k, samples: {original: [], app: []}, statements: {}, summary: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await once(pool, identifier, step, variant, a, true);
        await ho.vacuumHandoverTables(client, identifier);
      }
      // Same result, same rows written, before anything is timed.
      assert.deepEqual(check.app.check.result, check.original.check.result, `${step} ${k}: result differs`);
      assert.deepEqual(check.app.check.written, check.original.check.written, `${step} ${k}: written rows differ`);
      entry.outputHash = digest(JSON.stringify(check.original.check));
      entry.written = {inventoryRows: check.app.check.written.inventory.length, notifications: check.app.check.written.notifications.length};
      for (const variant of ['original', 'app']) entry.statements[variant] = check[variant].statements;
      const slowest = Math.max(check.original.ms, check.app.ms);
      const reps = slowest > 5000 ? Math.min(repetitions, 3) : slowest > 1000 ? Math.min(repetitions, 10) : repetitions;
      const warm = slowest > 5000 ? Math.min(warmups, 1) : slowest > 1000 ? Math.min(warmups, 2) : warmups;
      entry.repetitions = reps; entry.warmups = warm;
      for (let i = 0; i < warm; i++) for (const variant of ['original', 'app']) { await once(pool, identifier, step, variant, a); await ho.vacuumHandoverTables(client, identifier); }
      for (let i = 0; i < reps; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const run = await once(pool, identifier, step, variant, a);
          assert.equal(run.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(run.ms);
          await ho.vacuumHandoverTables(client, identifier);
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} ${step.padEnd(11)} K=${String(k).padEnd(3)} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(3)}ms app=${entry.summary.app.medianMs.toFixed(3)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`);
    };

    report.indexes = {};
    for (state of report.states) {
      report.indexes[state] = await support.applyIndexState(client, schema, identifier, state);
      await ho.vacuumHandoverTables(client, identifier);
      for (const step of Object.keys(steps)) for (const k of itemCounts) await measure(step, k);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Hand-over benchmark failed:', report.failure.message);
  } finally {
    if (pool) await pool.end().catch(() => {});
    if (created && process.env.SQL_BENCHMARK_KEEP_SCHEMA !== 'yes') await client.query(`DROP SCHEMA ${identifier} CASCADE`).then(() => { report.cleanup = 'synthetic schema dropped'; },
      () => { report.cleanup = 'drop failed; schema ' + schema + ' retained'; });
    else if (created) report.cleanup = 'schema ' + schema + ' kept (SQL_BENCHMARK_KEEP_SCHEMA=yes)';
    await client.end().catch(() => {});
    report.finishedAt = new Date().toISOString(); save();
    console.log('Report: ' + file);
  }
}
if (require.main === module) main().catch(error => { console.error('Hand-over benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {steps, once};
