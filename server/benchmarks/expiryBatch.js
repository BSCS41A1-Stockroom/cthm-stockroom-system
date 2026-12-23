"use strict";
// 2026-12-23 (round 11): the request expiry, per-request against set-based. processExpiredRequests
// as it was (expiryBatchBaseline.js, commit 24331fd: 4 statements + 5 or 6 per expired request)
// and as it is now (controllers/overdueController.js: 5 statements for any number of expired
// requests, 4 when none), called as the nightly job calls it, through one pooled connection. The
// lazy expiry (round 10) calls the same function after its probe, so it gains the same.
// Timed with D requests due (SQL_BENCHMARK_DUE, default 0,1,3,10,30); D = 0 checks that nothing
// changed when nothing is due.
// Runs: the COMMIT is replaced by a ROLLBACK (actionOverheadSupport.instrumentedPool), so every run
// starts from the same rows. The tables are vacuumed and analyzed before each workload; between
// timed runs only runs that wrote rows (D > 0) are followed by a plain VACUUM, outside the timing
// (round 10 rule: an ANALYZE between runs added about 2 ms to the next run's first statement).
// Before anything is timed, both versions' writes are compared (first run of each). One
// EXPLAIN (ANALYZE, BUFFERS) per workload, in a transaction that is rolled back and not timed: the
// set-based statement, and the original's two per-request statements that read a whole table
// under the live indexes (the item lock and the event delete, for the first due request).
// Run under the live indexes and with migrations 050-052.
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/expiryBatch.js (disposable TEST_DATABASE_URL and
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
const job = require('./overdueJobSupport');
const ao = require('./actionOverheadSupport');
const baseline = require('./expiryBatchBaseline');
const {EXPIRE_REQUESTS, processExpiredRequests} = require('../controllers/overdueController');

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const list = (value, fallback, max) => (value || fallback).split(',').map(v => integer(v, 0, 0, max));
const run = (variant, pool) => (variant === 'original' ? baseline.processExpiredRequests(pool) : processExpiredRequests(pool));

// One expiry run through the instrumented pool (capture: also what it committed).
async function expiryOnce(pool, identifier, variant, capture = false) {
  const instrumented = ao.instrumentedPool(pool, identifier, {capture});
  const started = performance.now();
  const result = await run(variant, instrumented);
  const ms = performance.now() - started;
  return {ms, statements: instrumented.run.statements, check: capture ? {result, snapshot: instrumented.run.snapshot} : null};
}

const explainSql = (sql) => `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`;
const planSummary = (plan) => {
  const top = plan[0];
  const scans = [];
  const walk = (node) => {
    if (/Scan/.test(node['Node Type'])) scans.push({node: node['Node Type'], relation: node['Relation Name'] ?? null, index: node['Index Name'] ?? null,
      rows: node['Actual Rows'], loops: node['Actual Loops']});
    for (const child of node.Plans || []) walk(child);
  };
  walk(top.Plan);
  return {planningMs: top['Planning Time'], executionMs: top['Execution Time'], sharedHit: top.Plan['Shared Hit Blocks'],
    sharedRead: top.Plan['Shared Read Blocks'], scans};
};

// The set-based statement under EXPLAIN ANALYZE: the app code runs as usual, its expiry statement is
// explained (which runs it) and answered with "nothing short", and the COMMIT becomes a ROLLBACK.
async function explainApp(pool, identifier) {
  const instrumented = ao.instrumentedPool(pool, identifier, {capture: false});
  let plan = null;
  const wrapped = {
    async connect() {
      const client = await instrumented.connect();
      return {
        async query(sql, values) {
          if (sql !== EXPIRE_REQUESTS) return client.query(sql, values);
          const result = await client.query(explainSql(sql), values);
          plan = result.rows[0]['QUERY PLAN'];
          return {rowCount: 1, rows: [{notices: 0, short: null, items: null}]};
        },
        release(error) { client.release(error); },
      };
    },
  };
  await processExpiredRequests(wrapped);
  return plan && planSummary(plan);
}

// The original's item lock and event delete for one request, explained in a rolled-back transaction.
async function explainOriginal(pool, identifier, requestId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const s = identifier;
    const items = (await client.query(explainSql(`SELECT inventory_id, quantity FROM ${s}.borrow_request_items WHERE request_id=$1 ORDER BY inventory_id FOR UPDATE`), [requestId])).rows[0]['QUERY PLAN'];
    const events = (await client.query(explainSql(`DELETE FROM ${s}.calendar_events WHERE borrow_request_id=$1`), [requestId])).rows[0]['QUERY PLAN'];
    return {itemLock: planSummary(items), eventDelete: planSummary(events)};
  } finally { await client.query('ROLLBACK').catch(() => {}); client.release(); }
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const dueCounts = list(process.env.SQL_BENCHMARK_DUE, '0,1,3,10,30', 200);
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261223);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `expiry-batch-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/expiryBatch.js', 'benchmarks/expiryBatchBaseline.js', 'benchmarks/actionOverheadSupport.js',
    'benchmarks/handoverSupport.js', 'benchmarks/borrowWritePathSupport.js', 'benchmarks/overdueJobSupport.js', 'benchmarks/appQuerySupport.js',
    'controllers/overdueController.js', 'utils/reservations.js', 'utils/auditLog.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, dueCounts, repetitions, warmups, orderSeed: 20261223,
    design: '{original per-request expiry, round 11 set-based expiry} x {live indexes, + migrations 050-052} x {D requests due}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of processExpiredRequests on one pooled connection (its own transaction, COMMIT replaced by ROLLBACK); statements counted per run; one untimed EXPLAIN (ANALYZE, BUFFERS) per workload',
    vacuumRule: 'VACUUM (ANALYZE) before each workload; between timed runs a plain VACUUM only after runs that wrote rows (D > 0)',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency); the COMMIT is replaced by a ROLLBACK (the commit itself is the same one statement in both versions); one session, so waiting on another session\'s locks is not timed (the equivalence test covers it).'};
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
    await ao.prepareOverheadTables(client, identifier);
    const s = identifier;
    report.tableRows = (await client.query(`SELECT
        (SELECT count(*)::int FROM ${s}.borrow_requests) AS borrow_requests,
        (SELECT count(*)::int FROM ${s}.borrow_request_items) AS borrow_request_items,
        (SELECT count(*)::int FROM ${s}.calendar_events) AS calendar_events,
        (SELECT count(*)::int FROM ${s}.inventory) AS inventory,
        (SELECT count(*)::int FROM ${s}.borrow_requests WHERE status IN ('Pending','Validated','Approved')) AS active_requests`)).rows[0];
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);
    save();

    let state = null;
    const measure = async (due) => {
      const dueIds = await ao.setDueCount(client, identifier, due);
      await ao.vacuumOverheadTables(client, identifier);
      const entry = {state, due, samples: {original: [], app: []}, statements: {}, summary: {}, firstMs: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await expiryOnce(pool, identifier, variant, true);
        await ao.vacuumOverheadTables(client, identifier);
      }
      // The same rows committed, before anything is timed.
      assert.deepEqual(check.app.check.result, check.original.check.result, `expiry ${due}: result`);
      assert.deepEqual(check.app.check.snapshot, check.original.check.snapshot, `expiry ${due}: rows written`);
      const written = check.original.check.snapshot;
      assert.equal(written.requests.length, due, `expiry ${due}: expired requests`);
      entry.written = {requests: written.requests.length, inventoryRows: written.inventory.length, notifications: written.notifications.length, audit: written.audit.length};
      entry.dueRequestIds = dueIds;
      entry.items = due ? Number((await client.query(`SELECT count(*)::int AS n FROM ${s}.borrow_request_items WHERE request_id = ANY($1::bigint[])`, [dueIds])).rows[0].n) : 0;
      entry.events = due ? Number((await client.query(`SELECT count(*)::int AS n FROM ${s}.calendar_events WHERE borrow_request_id = ANY($1::bigint[])`, [dueIds])).rows[0].n) : 0;
      entry.outputHash = digest(JSON.stringify(written));
      for (const variant of ['original', 'app']) { entry.statements[variant] = check[variant].statements; entry.firstMs[variant] = check[variant].ms; }
      if (due > 0) {
        entry.explain = {app: await explainApp(pool, identifier), original: await explainOriginal(pool, identifier, Math.min(...dueIds))};
      }
      // Nothing due: neither version writes a row, so there is nothing to vacuum between runs.
      const between = due === 0 ? async () => {} : () => ao.vacuumOverheadTables(client, identifier, {analyze: false});
      await ao.vacuumOverheadTables(client, identifier);

      const slowest = Math.max(...Object.values(entry.firstMs));
      const reps = slowest > 5000 ? Math.min(repetitions, 3) : slowest > 1000 ? Math.min(repetitions, 10) : repetitions;
      const warm = slowest > 5000 ? Math.min(warmups, 1) : slowest > 1000 ? Math.min(warmups, 2) : warmups;
      entry.repetitions = reps; entry.warmups = warm;
      for (let i = 0; i < warm; i++) for (const variant of ['original', 'app']) { await expiryOnce(pool, identifier, variant); await between(); }
      for (let i = 0; i < reps; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const result = await expiryOnce(pool, identifier, variant);
          assert.equal(result.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(result.ms);
          await between();
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} due=${String(due).padEnd(3)} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(3)}ms app=${entry.summary.app.medianMs.toFixed(3)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`);
    };

    report.indexes = {};
    for (state of report.states) {
      report.indexes[state] = await support.applyIndexState(client, schema, identifier, state);
      await client.query('RESET search_path');
      await job.jobIndexes(client, identifier);
      await ao.vacuumOverheadTables(client, identifier);
      for (const due of dueCounts) await measure(due);
      await ao.setDueCount(client, identifier, null);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Expiry benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Expiry benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {expiryOnce};
