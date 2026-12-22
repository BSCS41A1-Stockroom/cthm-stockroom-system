"use strict";
// 2026-12-23 (round 6): the daily overdue job (GET /api/jobs/overdue, Vercel cron 00:00 UTC)
// timed step by step: the original per-request loop (overdueJobBaseline.js) against the
// set-based version (controllers/overdueController.js), called exactly as the controller
// calls them, through one pooled connection (production on Vercel uses a pool of 1), under
// the live indexes and again with migrations 050-052 (050 adds the borrow_request_items
// (request_id, inventory_id) index that the per-request case insert would use).
//   overdue step:  N overdue requests (SQL_BENCHMARK_OVERDUE, default 10,100,1000) on the
//                  synthetic 100 000-request dataset, in three states: first detection (cases
//                  and audit rows created), next day (already detected: notices only), and a
//                  same-day rerun (every notice already sent: nothing written);
//   deadline step: every reminder due within 3 days in the same data, first run and rerun.
// Each run's COMMIT is replaced by ROLLBACK (after checking what it wrote), so every run starts
// from the same rows; written tables are vacuumed between runs, outside the timing.
// Local database: the times have almost no network in them. The statement count of each run
// is recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/overdueJob.js (disposable TEST_DATABASE_URL and
// SQL_BENCHMARK_ALLOW_DISPOSABLE=yes). Optional: SQL_BENCHMARK_SIZE (100000),
// SQL_BENCHMARK_OVERDUE, SQL_BENCHMARK_REPETITIONS (30), SQL_BENCHMARK_WARMUPS (5).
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
const baseline = require('./overdueJobBaseline');
const app = require('../controllers/overdueController');

const steps = {
  overdue: {original: baseline.processOverdueBorrowings, app: app.processOverdueBorrowings},
  deadlines: {original: baseline.processUpcomingDeadlines, app: app.processUpcomingDeadlines},
};
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};

async function once(pool, identifier, step, variant, capture = false) {
  const instrumented = job.instrumentedPool(pool, identifier, 'rollback');
  instrumented.run.capture = capture;
  const started = performance.now();
  const result = await steps[step][variant](instrumented);
  const ms = performance.now() - started;
  return {ms, result, statements: instrumented.run.statements, snapshot: instrumented.run.snapshot};
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const overdueCounts = (process.env.SQL_BENCHMARK_OVERDUE || '10,100,1000').split(',').map(v => integer(v, 10, 0, 100000));
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261222);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `overdue-job-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/overdueJob.js', 'benchmarks/overdueJobSupport.js', 'benchmarks/overdueJobBaseline.js',
    'benchmarks/appQuerySupport.js', 'controllers/overdueController.js', 'utils/auditLog.js', 'utils/deadlineReminderQueries.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, overdueCounts, repetitions, warmups, orderSeed: 20261222,
    design: '{original per-request job, set-based job} x {live indexes, + migrations 050-052} x {N overdue requests} x {first detection, next day, same-day rerun}; deadline reminders first run and rerun',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of one job step (BEGIN to ROLLBACK-in-place-of-COMMIT) on one pooled connection; statements counted per run; no EXPLAIN',
    repetitionRule: 'runs taking 1-5 s: at most 10 timed runs and 2 warm-ups; over 5 s: 3 runs and 1 warm-up',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency); COMMIT replaced by ROLLBACK, so the WAL flush of a real commit (one per run in both versions) is not timed.'};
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
    await job.prepareJobTables(client, identifier);
    const anchor = report.dataset.anchor;
    const base = await job.marks(client, identifier);
    report.baseMarks = base;
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    // Loopback round trip of one trivial statement on the same pooled connection.
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);
    save();

    let state = null;
    const measure = async (step, n, scenario, counts) => {
      const entry = {state, step, overdue: n, scenario, counts, samples: {original: [], app: []}, statements: {}, results: {}, summary: {}};
      // Same rows written, before anything is timed.
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await once(pool, identifier, step, variant, true);
        await job.vacuumJobTables(client, identifier);
      }
      assert.deepEqual(check.app.result, check.original.result, `${step} N=${n} ${scenario}: return value differs`);
      assert.deepEqual(check.app.snapshot, check.original.snapshot, `${step} N=${n} ${scenario}: written rows differ`);
      entry.outputHash = digest(JSON.stringify(check.original.snapshot));
      entry.written = {notifications: check.app.snapshot.notifications.length, cases: check.app.snapshot.cases.length,
        auditRows: check.app.snapshot.audit.length, requestsUpdated: check.app.snapshot.requests.length};
      for (const variant of ['original', 'app']) { entry.statements[variant] = check[variant].statements; entry.results[variant] = check[variant].result; }
      // Repetition rule of the other harnesses, from the slower version's checked run.
      const slowest = Math.max(check.original.ms, check.app.ms);
      const reps = slowest > 5000 ? Math.min(repetitions, 3) : slowest > 1000 ? Math.min(repetitions, 10) : repetitions;
      const warm = slowest > 5000 ? Math.min(warmups, 1) : slowest > 1000 ? Math.min(warmups, 2) : warmups;
      entry.repetitions = reps; entry.warmups = warm;
      for (let i = 0; i < warm; i++) for (const variant of ['original', 'app']) { await once(pool, identifier, step, variant); await job.vacuumJobTables(client, identifier); }
      for (let i = 0; i < reps; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const run = await once(pool, identifier, step, variant);
          assert.equal(run.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(run.ms);
          await job.vacuumJobTables(client, identifier);
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} ${step.padEnd(9)} N=${String(n).padEnd(5)} ${scenario.padEnd(15)} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(1)}ms app=${entry.summary.app.medianMs.toFixed(1)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`);
    };

    report.indexes = {};
    for (state of report.states) {
      report.indexes[state] = await support.applyIndexState(client, schema, identifier, state);
      await job.jobIndexes(client, identifier);
      for (const n of overdueCounts) {
        await job.resetJobState(client, identifier, base);
        let counts = await job.setOverdueCount(client, identifier, anchor, n);
        await job.vacuumJobTables(client, identifier);
        await measure('overdue', n, 'first detection', counts);
        // One committed run (set-based), then today's overdue notices removed: the next day.
        await app.processOverdueBorrowings(job.instrumentedPool(pool, identifier, 'commit'));
        await job.dropTodaysOverdueNotices(client, identifier, base);
        counts = await job.counts(client, identifier, anchor);
        await measure('overdue', n, 'next day', counts);
        await app.processOverdueBorrowings(job.instrumentedPool(pool, identifier, 'commit'));
        await job.vacuumJobTables(client, identifier);
        counts = await job.counts(client, identifier, anchor);
        await measure('overdue', n, 'same-day rerun', counts);
      }
      // Deadline reminders do not depend on the overdue count (moved requests stay outside the
      // 3-day window); measured once on the loaded data.
      await job.resetJobState(client, identifier, base);
      let counts = await job.setOverdueCount(client, identifier, anchor, null);
      await job.vacuumJobTables(client, identifier);
      await measure('deadlines', null, 'first run', counts);
      await app.processUpcomingDeadlines(job.instrumentedPool(pool, identifier, 'commit'));
      await job.vacuumJobTables(client, identifier);
      counts = await job.counts(client, identifier, anchor);
      await measure('deadlines', null, 'same-day rerun', counts);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Overdue job benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Overdue job benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {steps, once};
