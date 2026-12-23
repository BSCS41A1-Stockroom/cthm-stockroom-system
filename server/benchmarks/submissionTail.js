"use strict";
// 2026-12-23 (round 12): a valid submission's writes, seven statements against two. The tail of
// withValidation as it was (submissionTailBaseline.js, commit b2edb7e: the request, signature,
// authorization, items, reservations, audit entry and notices, one statement each) and as it is
// now (persistSubmission in controllers/borrowController.js: one statement for the request's rows
// and one for the audit entry and notices). Reschedule shares the same tail.
// Timed with K items per request (SQL_BENCHMARK_ITEMS, default 1,2,3,10; live requests hold 1 or
// 2) and the borrower's signature (7,712 bytes, the live median), through one pooled connection.
// Each run: the identity sequences reset (so both versions write the same ids), BEGIN, the request's
// inventory rows locked FOR UPDATE in id order as loadValidationContext locks them (untimed), the
// tail (timed: client-observed wall time from its first statement to its last), ROLLBACK. Every
// run writes rows, so each is followed by a plain VACUUM of the written tables, outside the timing
// (round 10 rule: no ANALYZE between runs). The tables are vacuumed and analyzed before each
// workload. Before anything is timed, both versions' writes are compared (first run of each).
// One EXPLAIN (ANALYZE, BUFFERS) of every tail statement per workload and version, each inside a
// savepoint that is rolled back before the statement runs for real, untimed: planning and
// execution time on the server.
// Run under the live indexes and with migrations 050-052 (which add indexes to borrow_requests,
// borrow_request_items and audit_logs, so they cost every submission a little).
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/submissionTail.js (disposable TEST_DATABASE_URL and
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
const baseline = require('./submissionTailBaseline');
const {persistSubmission} = require('../controllers/borrowController');

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const list = (value, fallback, max) => (value || fallback).split(',').map(v => integer(v, 0, 1, max));
const tailFunction = (variant) => (variant === 'original' ? baseline.originalPersistSubmission : persistSubmission);
const WRITTEN = ['borrow_requests', 'borrow_request_student_signatures', 'borrow_request_authorizations', 'borrow_request_items',
  'inventory', 'notifications', 'audit_logs'];
// K bulk items (the ids ending in 0 are serialized and skipped), one unit each.
const bulk = (n) => Array.from({length: n}, (_, i) => [i + 1 + Math.floor(i / 9), 1]);

// One tail in a rolled-back transaction (capture: also what it wrote). wrap(client) may replace
// the client the tail sees (EXPLAIN).
async function tailOnce(pool, identifier, base, variant, input, {capture = false, wrap = null} = {}) {
  await st.resetSequences(pool, identifier, base);
  const client = await ao.benchClient(pool, identifier);
  const inventoryIds = [...new Set(input.request.items.map(i => i.inventoryId))];
  try {
    await client.raw.query('BEGIN');
    await client.raw.query('SELECT id FROM inventory WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [inventoryIds]);
    const start = client.run.statements;
    const started = performance.now();
    const saved = await tailFunction(variant)(wrap ? wrap(client) : client, input.request, input.options, input.borrowerSignature);
    const ms = performance.now() - started;
    const statements = client.run.statements - start;
    const snapshot = capture ? await st.submissionSnapshot(client.raw, identifier, base, saved, inventoryIds) : null;
    return {ms, statements, snapshot};
  } finally {
    await client.raw.query('ROLLBACK').catch(() => {});
    await client.release();
  }
}

const planSummary = (plan) => {
  const top = plan[0];
  const triggers = (top.Triggers || []).map(t => ({name: t['Trigger Name'], relation: t.Relation ?? null, ms: t.Time, calls: t.Calls}));
  return {planningMs: top['Planning Time'], executionMs: top['Execution Time'], node: top.Plan['Node Type'], triggers};
};

// Every tail statement explained (EXPLAIN ANALYZE runs it) inside a savepoint that is rolled back,
// then run for real, so the tail goes on as usual.
async function explainTail(pool, identifier, base, variant, input) {
  const plans = [];
  const wrap = (client) => ({
    async query(sql, values) {
      await client.raw.query('SAVEPOINT explain_tail');
      const sent = sql.replaceAll('public.', identifier + '.');
      const result = await client.raw.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sent}`, values);
      await client.raw.query('ROLLBACK TO SAVEPOINT explain_tail');
      plans.push({statement: sql.trim().split('\n')[0].slice(0, 80), ...planSummary(result.rows[0]['QUERY PLAN'])});
      return client.query(sql, values);
    },
  });
  await tailOnce(pool, identifier, base, variant, input, {wrap});
  return {statements: plans, planningMs: plans.reduce((n, p) => n + p.planningMs, 0), executionMs: plans.reduce((n, p) => n + p.executionMs, 0)};
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const itemCounts = list(process.env.SQL_BENCHMARK_ITEMS, '1,2,3,10', 50);
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261223);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `submission-tail-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/submissionTail.js', 'benchmarks/submissionTailBaseline.js', 'benchmarks/submissionTailSupport.js',
    'benchmarks/actionOverheadSupport.js', 'benchmarks/handoverSupport.js', 'benchmarks/borrowWritePathSupport.js',
    'benchmarks/overdueJobSupport.js', 'benchmarks/appQuerySupport.js', 'controllers/borrowController.js', 'utils/actionRecord.js',
    'utils/auditLog.js', 'utils/notifications.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, itemCounts, repetitions, warmups, orderSeed: 20261223,
    design: '{original seven-statement tail, round 12 two-statement tail} x {live indexes, + migrations 050-052} x {K items}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of the submission write tail on one pooled connection, inside a transaction that is rolled back (inventory rows locked first, untimed); statements counted per run; one untimed EXPLAIN (ANALYZE, BUFFERS) of every tail statement per workload and version',
    vacuumRule: 'VACUUM (ANALYZE) before each workload; a plain VACUUM of the written tables after every run (each run writes rows), outside the timing',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency); the transaction is rolled back, so COMMIT is not timed (one statement in both versions); the checks before the tail (17 statements, unchanged) are not timed; one session, so waiting on other sessions\' locks is not timed.'};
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
        (SELECT count(*)::int FROM ${s}.borrow_requests) AS borrow_requests,
        (SELECT count(*)::int FROM ${s}.borrow_request_items) AS borrow_request_items,
        (SELECT count(*)::int FROM ${s}.borrow_request_authorizations) AS borrow_request_authorizations,
        (SELECT count(*)::int FROM ${s}.notifications) AS notifications,
        (SELECT count(*)::int FROM ${s}.audit_logs) AS audit_logs,
        (SELECT count(*)::int FROM ${s}.profiles WHERE role = 'admin' AND is_active) AS active_admins,
        (SELECT count(*)::int FROM ${s}.professor_section_assignments) AS professor_section_assignments`)).rows[0];
    const base = await st.sequenceBase(client, identifier);
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);
    save();
    const between = async () => { for (const t of WRITTEN) await client.query(`VACUUM ${s}.${t}`); };

    let state = null;
    const measure = async (k) => {
      const input = await st.submissionInput(client, identifier, {k, items: bulk(k)});
      await st.vacuumSubmissionTables(client, identifier);
      const entry = {state, items: k, signatureBytes: input.borrowerSignature.image_data.length, samples: {original: [], app: []},
        statements: {}, summary: {}, firstMs: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await tailOnce(pool, identifier, base, variant, input, {capture: true});
        await between();
      }
      // The same rows written, before anything is timed.
      assert.deepEqual(check.app.snapshot, check.original.snapshot, `${k} items: rows written`);
      const written = check.original.snapshot;
      assert.equal(written.items.length, k, `${k} items: items written`);
      entry.written = {requests: written.requests.length, signatures: written.signatures.length, authorizations: written.authorizations.length,
        items: written.items.length, inventoryRows: written.inventory.length, notifications: written.notifications.length, audit: written.audit.length};
      entry.outputHash = digest(JSON.stringify(written));
      for (const variant of ['original', 'app']) { entry.statements[variant] = check[variant].statements; entry.firstMs[variant] = check[variant].ms; }
      entry.explain = {};
      for (const variant of ['original', 'app']) { entry.explain[variant] = await explainTail(pool, identifier, base, variant, input); await between(); }
      await st.vacuumSubmissionTables(client, identifier);

      entry.repetitions = repetitions; entry.warmups = warmups;
      for (let i = 0; i < warmups; i++) for (const variant of ['original', 'app']) { await tailOnce(pool, identifier, base, variant, input); await between(); }
      for (let i = 0; i < repetitions; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const result = await tailOnce(pool, identifier, base, variant, input);
          assert.equal(result.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(result.ms);
          await between();
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} items=${String(k).padEnd(3)} statements ${entry.statements.original}->${entry.statements.app}`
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
      for (const k of itemCounts) await measure(k);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Submission benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Submission benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {tailOnce, bulk};
