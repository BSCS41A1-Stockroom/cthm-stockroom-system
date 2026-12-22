"use strict";
// 2026-12-23 (round 7): the borrowing write path, round trips per user action. Three pieces of
// code timed in the original form (borrowWritePathBaseline.js, commit 8d8dccb) and the round 7
// form, called exactly as the app calls them, through one pooled connection:
//   closure check:  findClosure() over a request of D dates (SQL_BENCHMARK_DATES, default
//                   1,3,7,31; the app caps a range at 31). Every submission, approval, reschedule
//                   and staff status change runs it; the original took 1 + D advisory locks, one
//                   statement each, then the closure SELECT; round 7 takes the same locks in one
//                   statement, then the same SELECT;
//   item writes:    a submission of K items (SQL_BENCHMARK_ITEMS, default 1,2,3,10): an INSERT and
//                   an UPDATE per item, against one INSERT and one UPDATE in all (one item: the
//                   original two statements, unchanged). The inventory
//                   rows are first locked FOR UPDATE, untimed, as loadValidationContext does;
//   closure notices: confirming a closure that affects R requests (SQL_BENCHMARK_AFFECTED,
//                   default 1,10,100,1000): one INSERT per notice against one INSERT in all.
// Each run is BEGIN (untimed) -> the timed call -> what it wrote or locked is checked on the
// first run -> ROLLBACK, so every run starts from the same rows; written tables are vacuumed
// between runs, outside the timing. Run under the live indexes and with migrations 050-052.
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/borrowWritePath.js (disposable TEST_DATABASE_URL and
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
const wp = require('./borrowWritePathSupport');
const baseline = require('./borrowWritePathBaseline');
const closures = require('../utils/calendarClosures');
const {reserveRequestItems} = require('../controllers/borrowController');
const {notifyClosureImpact} = require('../controllers/closureController');

const steps = {
  closureCheck: {original: (c, a) => baseline.findClosure(c, a.dates, a.departmentId), app: (c, a) => closures.findClosure(c, a.dates, a.departmentId)},
  itemWrites: {original: (c, a) => baseline.originalReserveRequestItems(c, a.requestId, a.items), app: (c, a) => reserveRequestItems(c, a.requestId, a.items)},
  closureNotices: {original: (c, a) => baseline.originalNotifyClosureImpact(c, a.requests, a.title), app: (c, a) => notifyClosureImpact(c, a.requests, a.title)},
};
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const list = (value, fallback, max) => (value || fallback).split(',').map(v => integer(v, 1, 1, max));

// One run: BEGIN, untimed preparation, the timed call, an optional check of what it did, ROLLBACK.
async function once(pool, identifier, step, variant, args, capture = false) {
  const client = await wp.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    const before = capture ? await wp.marks(client.raw, identifier) : null;
    if (args.lockInventory) await client.raw.query(`SELECT id FROM ${identifier}.inventory WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE`, [args.lockInventory]);
    client.run.statements = 0;
    const started = performance.now();
    const result = await steps[step][variant](client, args);
    const ms = performance.now() - started;
    const statements = client.run.statements;
    let check = null;
    if (capture) check = {result, locks: await wp.heldAdvisoryLocks(client.raw), written: await wp.writeSnapshot(client.raw, identifier, before, args.lockInventory || [])};
    await client.raw.query('ROLLBACK');
    return {ms, statements, check};
  } catch (error) { await client.raw.query('ROLLBACK').catch(() => {}); throw error; }
  finally { await client.release(); }
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const dateCounts = list(process.env.SQL_BENCHMARK_DATES, '1,3,7,31', 31);
  const itemCounts = list(process.env.SQL_BENCHMARK_ITEMS, '1,2,3,10', 100);
  const affectedCounts = list(process.env.SQL_BENCHMARK_AFFECTED, '1,10,100,1000', 20000);
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261222);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `borrow-write-path-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/borrowWritePath.js', 'benchmarks/borrowWritePathSupport.js', 'benchmarks/borrowWritePathBaseline.js',
    'benchmarks/appQuerySupport.js', 'utils/calendarClosures.js', 'utils/notifications.js', 'utils/scheduleIntervals.js',
    'controllers/borrowController.js', 'controllers/closureController.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, dateCounts, itemCounts, affectedCounts, repetitions, warmups, orderSeed: 20261222,
    design: '{original statement-per-row code, round 7 set-based code} x {live indexes, + migrations 050-052} x {closure check over D dates, item writes of K items, closure notices for R affected requests}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of the call (inside an open transaction, BEGIN and ROLLBACK untimed) on one pooled connection; statements counted per run; no EXPLAIN',
    repetitionRule: 'runs taking 1-5 s: at most 10 timed runs and 2 warm-ups; over 5 s: 3 runs and 1 warm-up',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency); ROLLBACK instead of COMMIT, so the commit (one per action in both versions) is not timed; one session, so waiting on another session\'s closure lock is not measured.'};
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
    await wp.prepareWritePathTables(client, identifier);
    const anchor = report.dataset.anchor;
    const s = identifier;
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);

    // Inputs, fixed for the whole run.
    const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    // Requests 20 to 50 days ahead: no active closure in the synthetic data (the common case: the check passes).
    const closureArgs = (d) => ({dates: [addDays(anchor, 20), addDays(anchor, 20 + d - 1)], departmentId: 2});
    // Items with the most units available, so no reservation crosses the low-stock threshold
    // (the common case; crossing is covered by the integration test).
    const roomy = (await client.query(`SELECT id::text FROM ${s}.inventory ORDER BY quantity + coalesce(additional_qty,0) - coalesce(replaces,0)
      - coalesce(missing,0) - coalesce(breakage,0) - coalesce(defective,0) - coalesce(total_loss,0) - coalesce(reserved_quantity,0)
      - coalesce(borrowed_quantity,0) DESC, id LIMIT 100`)).rows.map(r => r.id);
    const nextRequestId = Number((await client.query(`SELECT max(id) + 1 AS id FROM ${s}.borrow_requests`)).rows[0].id);
    const itemArgs = (k) => {
      const ids = roomy.slice(0, k);
      return {requestId: nextRequestId, items: ids.map((id, i) => ({inventoryId: Number(id), quantity: 1 + (i % 3)})), lockInventory: ids.map(Number)};
    };
    // Open requests as createClosure's SELECT returns them (every one overlapping a whole-day closure).
    const noticeArgs = async (r) => ({title: 'Typhoon suspension', requests: (await client.query(`SELECT id, user_id, assigned_professor_user_id, status,
      borrow_date, return_date, start_time, end_time FROM ${s}.borrow_requests WHERE status IN ('Pending','Validated','Approved','Borrowed')
      ORDER BY id LIMIT $1`, [r])).rows});
    report.inputs = {closureDates: Object.fromEntries(dateCounts.map(d => [d, closureArgs(d).dates])),
      itemInventoryIds: roomy.slice(0, Math.max(...itemCounts)).map(Number)};
    save();

    let state = null;
    const measure = async (step, param, value, args) => {
      const entry = {state, step, [param]: value, samples: {original: [], app: []}, statements: {}, summary: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await once(pool, identifier, step, variant, args, true);
        await wp.vacuumWritePathTables(client, identifier);
      }
      // Same result, same locks held, same rows written, before anything is timed.
      assert.deepEqual(check.app.check.result ?? null, check.original.check.result ?? null, `${step} ${value}: return value differs`);
      assert.deepEqual(check.app.check.locks, check.original.check.locks, `${step} ${value}: advisory locks differ`);
      assert.deepEqual(check.app.check.written, check.original.check.written, `${step} ${value}: written rows differ`);
      entry.outputHash = digest(JSON.stringify(check.original.check));
      entry.locksHeld = check.app.check.locks.length;
      entry.written = {items: check.app.check.written.items.length, inventoryRows: check.app.check.written.inventory.length,
        notifications: check.app.check.written.notifications.length};
      for (const variant of ['original', 'app']) entry.statements[variant] = check[variant].statements;
      const slowest = Math.max(check.original.ms, check.app.ms);
      const reps = slowest > 5000 ? Math.min(repetitions, 3) : slowest > 1000 ? Math.min(repetitions, 10) : repetitions;
      const warm = slowest > 5000 ? Math.min(warmups, 1) : slowest > 1000 ? Math.min(warmups, 2) : warmups;
      entry.repetitions = reps; entry.warmups = warm;
      for (let i = 0; i < warm; i++) for (const variant of ['original', 'app']) { await once(pool, identifier, step, variant, args); await wp.vacuumWritePathTables(client, identifier); }
      for (let i = 0; i < reps; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const run = await once(pool, identifier, step, variant, args);
          assert.equal(run.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(run.ms);
          await wp.vacuumWritePathTables(client, identifier);
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} ${step.padEnd(14)} ${param}=${String(value).padEnd(5)} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(3)}ms app=${entry.summary.app.medianMs.toFixed(3)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`);
    };

    report.indexes = {};
    for (state of report.states) {
      report.indexes[state] = await support.applyIndexState(client, schema, identifier, state);
      await wp.vacuumWritePathTables(client, identifier);
      for (const d of dateCounts) await measure('closureCheck', 'dates', d, closureArgs(d));
      for (const k of itemCounts) await measure('itemWrites', 'items', k, itemArgs(k));
      for (const r of affectedCounts) await measure('closureNotices', 'affected', r, await noticeArgs(r));
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Borrow write-path benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Borrow write-path benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {steps, once};
