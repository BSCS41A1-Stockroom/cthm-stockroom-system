"use strict";
// 2026-12-23 (round 10): per-action overhead, round trips per call. Two pieces of code timed in
// the original form (actionOverheadBaseline.js, commit 7a568ff) and the round 10 form, called
// exactly as the app calls them, through one pooled connection:
//   expiry:  the lazy expiry that the request list, submission, validation, status-change and
//            reschedule handlers run before their own work. The original opens the expiry
//            transaction every time (BEGIN, try-lock, SELECT ... FOR UPDATE, COMMIT: 4 statements
//            when nothing is due); round 10 asks first (1 statement) and runs the original only when
//            a request is due (1 + the original's). Timed with D requests due
//            (SQL_BENCHMARK_DUE, default 0,1,10); D = 0 is the usual case.
//   notices: the notices one action sends (submission 2, professor authorization 3, staff
//            verification 2, cancellation of a validated request 3): one INSERT per notice against
//            one INSERT for all of them.
// Expiry runs: the COMMIT is replaced by a ROLLBACK (instrumentedPool), so every run starts from
// the same rows. Notice runs: BEGIN -> the timed call -> ROLLBACK. The tables are vacuumed and
// analyzed before each workload; between timed runs only runs that wrote rows are followed by a
// plain VACUUM (expiry with requests due), outside the timing: an ANALYZE between runs added about
// 2 ms to the next run's first statement (measured), and the notices' few rolled-back rows per run
// do not need one. Before anything is timed, both versions' writes are compared (first run of
// each). Run under the live indexes and with migrations 050-052.
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/actionOverhead.js (disposable TEST_DATABASE_URL and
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
const baseline = require('./actionOverheadBaseline');
const {expireDueRequests} = require('../controllers/overdueController');
const {notifyAll} = require('../utils/notifications');

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const list = (value, fallback, max) => (value || fallback).split(',').map(v => integer(v, 0, 0, max));

// One expiry run through the instrumented pool (capture: also what it committed).
async function expiryOnce(pool, identifier, variant, capture = false) {
  const instrumented = ao.instrumentedPool(pool, identifier, {capture});
  const started = performance.now();
  const result = await (variant === 'original' ? baseline.originalExpiry(instrumented) : expireDueRequests(instrumented));
  const ms = performance.now() - started;
  return {ms, statements: instrumented.run.statements, check: capture ? {result, snapshot: instrumented.run.snapshot} : null};
}

// One notice run: BEGIN, the timed call, an optional read of what it wrote, ROLLBACK.
async function noticesOnce(pool, identifier, variant, notices, capture = false) {
  const client = await ao.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    const before = capture ? await ao.marks(client.raw, identifier) : null;
    client.run.statements = 0;
    const started = performance.now();
    await (variant === 'original' ? baseline.originalNotices(client, notices) : notifyAll(client, notices));
    const ms = performance.now() - started;
    const statements = client.run.statements;
    const check = capture ? await ao.noticeSnapshot(client.raw, identifier, before) : null;
    await client.raw.query('ROLLBACK');
    return {ms, statements, check};
  } catch (error) { await client.raw.query('ROLLBACK').catch(() => {}); throw error; }
  finally { await client.release(); }
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const dueCounts = list(process.env.SQL_BENCHMARK_DUE, '0,1,10', 100);
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261223);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `action-overhead-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/actionOverhead.js', 'benchmarks/actionOverheadSupport.js', 'benchmarks/actionOverheadBaseline.js',
    'benchmarks/handoverSupport.js', 'benchmarks/borrowWritePathSupport.js', 'benchmarks/overdueJobSupport.js', 'benchmarks/appQuerySupport.js',
    'controllers/overdueController.js', 'controllers/borrowController.js', 'controllers/authorizationController.js',
    'utils/notifications.js', 'utils/reservations.js', 'utils/auditLog.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, dueCounts, repetitions, warmups, orderSeed: 20261223,
    design: '{original code, round 10 code} x {live indexes, + migrations 050-052} x {lazy expiry with D due, the notices of 4 actions}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of the call on one pooled connection (expiry: its own transaction, COMMIT replaced by ROLLBACK; notices: inside an open transaction, BEGIN and ROLLBACK untimed); statements counted per run; no EXPLAIN',
    vacuumRule: 'VACUUM (ANALYZE) before each workload; between timed runs a plain VACUUM only after runs that wrote rows (expiry with requests due); none for expiry with nothing due or for the notices',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency); the expiry COMMIT is replaced by a ROLLBACK (a commit of an empty transaction is cheap, and the round 10 code sends none when nothing is due); one session, so waiting on another session\'s expiry lock is not timed (the equivalence test covers it).'};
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
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);

    const one = async (sql) => (await client.query(sql)).rows[0];
    const studentId = (await one(`SELECT user_id FROM ${s}.profiles WHERE role = 'student' AND is_active ORDER BY user_id LIMIT 1`)).user_id;
    const professorId = (await one(`SELECT user_id FROM ${s}.profiles WHERE role = 'professor' AND is_active ORDER BY user_id LIMIT 1`)).user_id;
    const departmentId = (await one(`SELECT department_id::text AS id FROM ${s}.profiles WHERE role = 'staff' AND is_active
      GROUP BY department_id ORDER BY department_id LIMIT 1`)).id;
    const requestId = Number((await one(`SELECT max(id) + 1 AS id FROM ${s}.borrow_requests`)).id);
    const sets = ao.noticeSets({studentId, professorId, departmentId, requestId});
    report.inputs = {requestId, departmentId, activeProfiles: (await client.query(`SELECT role, count(*)::int AS n FROM ${s}.profiles
      WHERE is_active GROUP BY role ORDER BY role`)).rows, noticeSets: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length]))};
    save();

    let state = null;
    const timed = async (entry, run, vacuum) => {
      const slowest = Math.max(...Object.values(entry.firstMs));
      const reps = slowest > 5000 ? Math.min(repetitions, 3) : slowest > 1000 ? Math.min(repetitions, 10) : repetitions;
      const warm = slowest > 5000 ? Math.min(warmups, 1) : slowest > 1000 ? Math.min(warmups, 2) : warmups;
      entry.repetitions = reps; entry.warmups = warm;
      for (let i = 0; i < warm; i++) for (const variant of ['original', 'app']) { await run(variant); await vacuum(); }
      for (let i = 0; i < reps; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const result = await run(variant);
          assert.equal(result.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(result.ms);
          await vacuum();
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      const label = entry.step === 'expiry' ? `due=${entry.due}` : entry.action;
      console.log(`${state.padEnd(8)} ${entry.step.padEnd(8)} ${label.padEnd(14)} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(3)}ms app=${entry.summary.app.medianMs.toFixed(3)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`);
    };

    const measureExpiry = async (due) => {
      const dueIds = await ao.setDueCount(client, identifier, due);
      await ao.vacuumOverheadTables(client, identifier);
      const entry = {state, step: 'expiry', due, samples: {original: [], app: []}, statements: {}, summary: {}, firstMs: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await expiryOnce(pool, identifier, variant, true);
        await ao.vacuumOverheadTables(client, identifier);
      }
      // The same rows committed (none when nothing is due: the original commits an empty
      // transaction, round 10 opens none), before anything is timed.
      assert.deepEqual(check.app.check.result, check.original.check.result, `expiry ${due}: result`);
      if (due === 0) assert.equal(check.app.check.snapshot, null, 'expiry 0: round 10 commits nothing');
      else assert.deepEqual(check.app.check.snapshot, check.original.check.snapshot, `expiry ${due}: rows written`);
      const written = check.original.check.snapshot;
      assert.equal(written.requests.length, due, `expiry ${due}: expired requests`);
      entry.written = {requests: written.requests.length, inventoryRows: written.inventory.length, notifications: written.notifications.length, audit: written.audit.length};
      entry.dueRequestIds = dueIds;
      entry.outputHash = digest(JSON.stringify(written));
      for (const variant of ['original', 'app']) { entry.statements[variant] = check[variant].statements; entry.firstMs[variant] = check[variant].ms; }
      // Nothing due: neither version writes a row, so there is nothing to vacuum between runs.
      const between = due === 0 ? async () => {} : () => ao.vacuumOverheadTables(client, identifier, {analyze: false});
      await ao.vacuumOverheadTables(client, identifier);
      await timed(entry, (variant) => expiryOnce(pool, identifier, variant), between);
    };

    const vacuumNotices = () => client.query(`VACUUM (ANALYZE) ${s}.notifications`);
    const noVacuum = async () => {};
    const measureNotices = async (action) => {
      const notices = sets[action];
      const entry = {state, step: 'notices', action, notices: notices.length, samples: {original: [], app: []}, statements: {}, summary: {}, firstMs: {}};
      const check = {};
      for (const variant of ['original', 'app']) { check[variant] = await noticesOnce(pool, identifier, variant, notices, true); await vacuumNotices(); }
      assert.deepEqual(check.app.check.set, check.original.check.set, `${action}: notices differ`);
      const withoutRecipient = (rows) => rows.map(({recipient_user_id, ...rest}) => rest);
      assert.deepEqual(withoutRecipient(check.app.check.rows), withoutRecipient(check.original.check.rows), `${action}: notice order differs`);
      entry.written = {notifications: check.original.check.rows.length};
      entry.outputHash = digest(JSON.stringify(check.original.check.set));
      for (const variant of ['original', 'app']) { entry.statements[variant] = check[variant].statements; entry.firstMs[variant] = check[variant].ms; }
      await vacuumNotices();
      await timed(entry, (variant) => noticesOnce(pool, identifier, variant, notices), noVacuum);
    };

    report.indexes = {};
    for (state of report.states) {
      report.indexes[state] = await support.applyIndexState(client, schema, identifier, state);
      await client.query('RESET search_path');
      await job.jobIndexes(client, identifier);
      await ao.vacuumOverheadTables(client, identifier);
      for (const due of dueCounts) await measureExpiry(due);
      await ao.setDueCount(client, identifier, null);
      await ao.vacuumOverheadTables(client, identifier);
      for (const action of Object.keys(sets)) await measureNotices(action);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Action-overhead benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Action-overhead benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {expiryOnce, noticesOnce};
