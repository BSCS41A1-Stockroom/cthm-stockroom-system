"use strict";
// 2026-12-23 (round 13): an action's audit entry and notices, two statements against one. As it was
// (auditNoticesBaseline.js, commit 3aae964: writeAuditLog, then the notices) and as it is now
// (auditWithNotices in utils/actionRecord.js), with the audit entry and notices that ten handlers
// write (auditNoticesSupport.js). Timed per notice shape (SQL_BENCHMARK_SHAPES, default all five):
//   none   a QR printed: the audit entry alone (the same statement in both versions; a control),
//   user   the borrower (approval, professor rejection, return, accountability, QR issue/revoke),
//   two    the borrower and the admins (custodian verification),
//   three  the admins, the department's staff and the borrower (professor authorization),
//   four   the borrower, the department's staff and the admins, as a staff cancellation of a
//          validated request sends them (the most any changed handler sends).
// Through one pooled connection. Each run: the sequences reset (so both versions write the same
// ids), BEGIN, the pair (timed: client-observed wall time from its first statement to its last),
// ROLLBACK. Every run writes rows, so each is followed by a plain VACUUM of the two tables, outside
// the timing (round 10 rule: no ANALYZE between runs); the tables are vacuumed and analyzed before
// each workload. Before anything is timed, both versions' writes are compared (first run of each).
// One EXPLAIN (ANALYZE, BUFFERS) of every statement per workload and version, each inside a
// savepoint that is rolled back before the statement runs for real, untimed: planning and execution
// time on the server.
// Run under the live indexes and with migrations 050-052 (052 adds an audit_logs index).
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/auditNotices.js (disposable TEST_DATABASE_URL and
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
const ao = require('./actionOverheadSupport');
const st = require('./submissionTailSupport');
const an = require('./auditNoticesSupport');
const baseline = require('./auditNoticesBaseline');
const {auditWithNotices} = require('../utils/actionRecord');

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const pairFunction = (variant) => (variant === 'original' ? baseline.originalAuditThenNotices : auditWithNotices);
const WRITTEN = ['notifications', 'audit_logs'];
const SHAPES = {
  none: 'account QR printed (no notice)',
  user: 'custodian head approval',
  two: 'custodian verification',
  three: 'professor authorization',
  four: 'staff cancellation, validated',
};
const shapeOf = (key) => {
  const shape = an.actionShapes().find(s => s.name === SHAPES[key]);
  if (!shape) throw new TypeError('Invalid benchmark configuration');
  return shape;
};

// One pair in a rolled-back transaction (capture: also what it wrote). wrap(client) may replace
// the client the pair sees (EXPLAIN).
async function pairOnce(pool, identifier, base, variant, shape, {capture = false, wrap = null} = {}) {
  await st.resetSequences(pool, identifier, base);
  const client = await ao.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    const start = client.run.statements;
    const started = performance.now();
    await pairFunction(variant)(wrap ? wrap(client) : client, shape.actor, shape.entry, shape.notices);
    const ms = performance.now() - started;
    const statements = client.run.statements - start;
    const written = capture ? await an.written(client.raw, identifier, base) : null;
    return {ms, statements, written};
  } finally {
    await client.raw.query('ROLLBACK').catch(() => {});
    await client.release();
  }
}

const planSummary = (plan) => {
  const top = plan[0];
  return {planningMs: top['Planning Time'], executionMs: top['Execution Time'], node: top.Plan['Node Type']};
};

async function explainPair(pool, identifier, base, variant, shape) {
  const plans = [];
  const wrap = (client) => ({
    async query(sql, values) {
      await client.raw.query('SAVEPOINT explain_pair');
      const sent = sql.replaceAll('public.', identifier + '.');
      const result = await client.raw.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sent}`, values);
      await client.raw.query('ROLLBACK TO SAVEPOINT explain_pair');
      plans.push({statement: sql.trim().split('\n')[0].slice(0, 80), ...planSummary(result.rows[0]['QUERY PLAN'])});
      return client.query(sql, values);
    },
  });
  await pairOnce(pool, identifier, base, variant, shape, {wrap});
  return {statements: plans, planningMs: plans.reduce((n, p) => n + p.planningMs, 0), executionMs: plans.reduce((n, p) => n + p.executionMs, 0)};
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const shapes = (process.env.SQL_BENCHMARK_SHAPES || Object.keys(SHAPES).join(',')).split(',');
  shapes.forEach(shapeOf);
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261223);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `audit-notices-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/auditNotices.js', 'benchmarks/auditNoticesBaseline.js', 'benchmarks/auditNoticesSupport.js',
    'benchmarks/submissionTailSupport.js', 'benchmarks/actionOverheadSupport.js', 'benchmarks/handoverSupport.js',
    'benchmarks/borrowWritePathSupport.js', 'benchmarks/overdueJobSupport.js', 'benchmarks/appQuerySupport.js',
    'controllers/authorizationController.js', 'controllers/borrowController.js', 'controllers/qrController.js',
    'controllers/accountabilityController.js', 'utils/actionRecord.js', 'utils/auditLog.js', 'utils/notifications.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, shapes, shapeNames: SHAPES, repetitions, warmups, orderSeed: 20261223,
    design: '{original audit entry then notices, round 13 one statement} x {live indexes, + migrations 050-052} x {notice shape}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of an action\'s audit entry and notices on one pooled connection, inside a transaction that is rolled back; statements counted per run; one untimed EXPLAIN (ANALYZE, BUFFERS) of every statement per workload and version',
    vacuumRule: 'VACUUM (ANALYZE) before each workload; a plain VACUUM of notifications and audit_logs after every run (each run writes rows), outside the timing',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency); the transaction is rolled back, so COMMIT is not timed (one statement in both versions); the rest of each handler (unchanged) is not timed; one session, so waiting on other sessions\' locks is not timed.'};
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
    await st.prepareSubmissionTables(client, identifier);
    const s = identifier;
    report.tableRows = (await client.query(`SELECT
        (SELECT count(*)::int FROM ${s}.profiles) AS profiles,
        (SELECT count(*)::int FROM ${s}.notifications) AS notifications,
        (SELECT count(*)::int FROM ${s}.audit_logs) AS audit_logs,
        (SELECT count(*)::int FROM ${s}.profiles WHERE role = 'admin' AND is_active) AS active_admins,
        (SELECT count(*)::int FROM ${s}.profiles WHERE role = 'staff' AND is_active AND department_id = $1) AS department_staff`, [an.DEPARTMENT])).rows[0];
    const base = await st.sequenceBase(client, identifier);
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);
    save();
    const between = async () => { for (const t of WRITTEN) await client.query(`VACUUM ${s}.${t}`); };

    let state = null;
    const measure = async (key) => {
      const shape = shapeOf(key);
      await st.vacuumSubmissionTables(client, identifier);
      const entry = {state, shape: key, name: shape.name, site: shape.site, notices: shape.notices.length,
        samples: {original: [], app: []}, statements: {}, summary: {}, firstMs: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await pairOnce(pool, identifier, base, variant, shape, {capture: true});
        await between();
      }
      // The same rows written, before anything is timed.
      assert.deepEqual(check.app.written, check.original.written, `${key}: rows written`);
      const written = check.original.written;
      assert.equal(written.audit.length, 1, `${key}: one audit row`);
      entry.written = {notifications: written.notifications.length, audit: written.audit.length};
      entry.outputHash = digest(JSON.stringify(written));
      for (const variant of ['original', 'app']) { entry.statements[variant] = check[variant].statements; entry.firstMs[variant] = check[variant].ms; }
      entry.explain = {};
      for (const variant of ['original', 'app']) { entry.explain[variant] = await explainPair(pool, identifier, base, variant, shape); await between(); }
      await st.vacuumSubmissionTables(client, identifier);

      entry.repetitions = repetitions; entry.warmups = warmups;
      for (let i = 0; i < warmups; i++) for (const variant of ['original', 'app']) { await pairOnce(pool, identifier, base, variant, shape); await between(); }
      for (let i = 0; i < repetitions; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const result = await pairOnce(pool, identifier, base, variant, shape);
          assert.equal(result.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(result.ms);
          await between();
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} ${key.padEnd(5)} notices=${entry.written.notifications} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(3)}ms app=${entry.summary.app.medianMs.toFixed(3)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`
        + `  server plan+exec ${(entry.explain.original.planningMs + entry.explain.original.executionMs).toFixed(2)}->${(entry.explain.app.planningMs + entry.explain.app.executionMs).toFixed(2)}ms`);
    };

    report.indexes = {};
    for (state of report.states) {
      await support.applyIndexState(client, schema, identifier, state);
      await client.query('RESET search_path');
      await st.submissionIndexes(client, identifier);
      // The indexes the runs saw: the state's set plus submissionIndexes.
      report.indexes[state] = (await client.query('SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY tablename, indexname', [schema])).rows;
      for (const key of shapes) await measure(key);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Audit-and-notices benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Audit-and-notices benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {pairOnce, SHAPES};
