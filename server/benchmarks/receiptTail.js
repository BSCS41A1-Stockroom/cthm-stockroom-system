"use strict";
// 2026-12-23 (round 14): the calendar writes and the receipt of a release and of a return. As it
// was (receiptTailBaseline.js, commit c977f13) and as it is now:
//   release   the borrowing day and the return deadline (2 upserts -> 1, utils/borrowingCalendar.js)
//             and the claim receipt with its audit entry (2 -> 1, utils/transactionReceipt.js):
//             4 statements -> 2;
//   complete  a return that completes the request: its event and the removal of the deadline
//             (2 -> 1) and the return receipt with its audit entry (2 -> 1): 4 -> 2;
//   partial   a partial return: its event (1 -> 1, a CTE around the same INSERT) and the receipt
//             with its audit entry (2 -> 1): 3 -> 2;
//   control   the release's original against itself (the same statements on both sides): the
//             method's own noise, as round 13 learned to measure.
// Each for K = 1 and 5 items (2 units each; the receipt's snapshot lists them). The handlers send
// other statements between these (unchanged); only these are timed, back to back.
// Through one pooled connection. Each run: the sequences reset (so both versions write the same
// ids and receipt numbers), BEGIN, the request prepared (untimed: receiptTailSupport.prepareRun),
// the statements (timed: client-observed wall time from the first to the last), ROLLBACK. Every
// run writes rows, so each is followed by a plain VACUUM of the written tables, outside the timing
// (round 10 rule: no ANALYZE between runs); the tables are vacuumed and analyzed before each
// workload. Before anything is timed, both versions' writes are compared (first run of each).
// One EXPLAIN (ANALYZE, BUFFERS) of every timed statement per workload and version, each inside a
// savepoint that is rolled back before the statement runs for real, untimed.
// Run under the live indexes and with migrations 050-052 (052 adds an audit_logs index).
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/receiptTail.js (disposable TEST_DATABASE_URL and
// SQL_BENCHMARK_ALLOW_DISPOSABLE=yes). Optional: SQL_BENCHMARK_SIZE (100000),
// SQL_BENCHMARK_WORKLOADS (all), SQL_BENCHMARK_REPETITIONS (30), SQL_BENCHMARK_WARMUPS (5).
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
const rt = require('./receiptTailSupport');
const baseline = require('./receiptTailBaseline');
const {releaseCalendar, returnCalendar} = require('../utils/borrowingCalendar');
const {createReceiptWithAudit} = require('../utils/transactionReceipt');

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const WRITTEN = ['calendar_events', 'transaction_receipts', 'audit_logs', 'borrowing_returns', 'borrowing_return_items', 'borrow_request_items', 'borrow_requests'];
const WORKLOADS = {
  'release-1': {kind: 'release', k: 1}, 'release-5': {kind: 'release', k: 5},
  'complete-1': {kind: 'return-complete', k: 1}, 'complete-5': {kind: 'return-complete', k: 5},
  'partial-1': {kind: 'return-partial', k: 1}, 'partial-5': {kind: 'return-partial', k: 5},
  control: {kind: 'release', k: 1, control: true},
};
const workloadOf = (key) => {
  if (!WORKLOADS[key]) throw new TypeError('Invalid benchmark configuration');
  return WORKLOADS[key];
};

// The statements each version sends for a prepared run (rt.prepareRun), with the values the
// handlers pass: the receiving staff member as actor (req.user, also the receipt's createdBy;
// run.actor may replace it), a QR transaction, the request id as text.
function tail(variant, run) {
  const staff = run.actor ?? rt.people.staff;
  const {requestId} = run;
  if (run.kind === 'release') {
    const receipt = [{requestId, receiptType: 'claim', createdBy: staff.id, transactionMethod: 'qr', manualReason: null}, {receiptType: 'claim', requestId}];
    return variant === 'original'
      ? async (c) => { await baseline.originalReleaseCalendar(c, run); return baseline.originalReceiptThenAudit(c, staff, ...receipt); }
      : async (c) => { await releaseCalendar(c, run); return createReceiptWithAudit(c, staff, ...receipt); };
  }
  const receipt = [{requestId, receiptType: 'return', returnId: run.returnId, createdBy: staff.id, transactionMethod: 'qr'},
    {receiptType: 'return', requestId, returnId: run.returnId}];
  return variant === 'original'
    ? async (c) => { await baseline.originalReturnCalendar(c, {...run, returnResult: {rows: [{id: run.returnId}]}}); return baseline.originalReceiptThenAudit(c, staff, ...receipt); }
    : async (c) => { await returnCalendar(c, run); return createReceiptWithAudit(c, staff, ...receipt); };
}

// One run in a rolled-back transaction (capture: also what it wrote and the returned receipt).
// wrap(client) may replace the client the timed statements see (EXPLAIN).
async function runOnce(pool, identifier, base, requestId, variant, workload, {capture = false, wrap = null} = {}) {
  await rt.resetSequences(pool, identifier, base);
  const client = await ao.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    const run = await rt.prepareRun(client.raw, identifier, {requestId, kind: workload.kind, k: workload.k});
    const version = workload.control ? 'original' : variant;
    const start = client.run.statements;
    const started = performance.now();
    const receipt = await tail(version, run)(wrap ? wrap(client) : client);
    const ms = performance.now() - started;
    const statements = client.run.statements - start;
    const written = capture ? await rt.written(client.raw, identifier, base, requestId) : null;
    if (written) written.returned = JSON.parse(JSON.stringify({...receipt, created_at: undefined, verification_code: undefined}));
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

async function explainRun(pool, identifier, base, requestId, variant, workload) {
  const plans = [];
  const wrap = (client) => ({
    async query(sql, values) {
      await client.raw.query('SAVEPOINT explain_run');
      const sent = sql.replaceAll('public.', identifier + '.');
      const result = await client.raw.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sent}`, values);
      await client.raw.query('ROLLBACK TO SAVEPOINT explain_run');
      plans.push({statement: sql.trim().split('\n')[0].slice(0, 80), ...planSummary(result.rows[0]['QUERY PLAN'])});
      return client.query(sql, values);
    },
  });
  await runOnce(pool, identifier, base, requestId, variant, workload, {wrap});
  return {statements: plans, planningMs: plans.reduce((n, p) => n + p.planningMs, 0), executionMs: plans.reduce((n, p) => n + p.executionMs, 0)};
}

async function main() {
  const config = databaseConfig();
  const size = integer(process.env.SQL_BENCHMARK_SIZE, 100000, 1000, 1000000);
  const keys = (process.env.SQL_BENCHMARK_WORKLOADS || Object.keys(WORKLOADS).join(',')).split(',');
  keys.forEach(workloadOf);
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261223);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `receipt-tail-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/receiptTail.js', 'benchmarks/receiptTailBaseline.js', 'benchmarks/receiptTailSupport.js',
    'benchmarks/auditNoticesSupport.js', 'benchmarks/submissionTailSupport.js', 'benchmarks/actionOverheadSupport.js',
    'benchmarks/handoverSupport.js', 'benchmarks/borrowWritePathSupport.js', 'benchmarks/overdueJobSupport.js', 'benchmarks/appQuerySupport.js',
    'controllers/borrowController.js', 'utils/borrowingCalendar.js', 'utils/transactionReceipt.js', 'utils/auditLog.js', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, workloads: [], workloadKeys: keys, workloadDefinitions: WORKLOADS, repetitions, warmups,
    orderSeed: 20261223, itemQuantity: rt.ITEM_QUANTITY,
    design: '{original (c977f13), round 14} x {live indexes, + migrations 050-052} x {release, complete return, partial return, control} x {1, 5 items}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of the calendar statements and the receipt with its audit entry, back to back, on one pooled connection, inside a transaction that is rolled back; statements counted per run; one untimed EXPLAIN (ANALYZE, BUFFERS) of every timed statement per workload and version',
    vacuumRule: 'VACUUM (ANALYZE) before each workload; a plain VACUUM of the written tables after every run (each run writes rows), outside the timing',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    limits: 'Synthetic data; local database (loopback, no network latency); the transaction is rolled back, so COMMIT is not timed; the handlers\' other statements (unchanged, sent between these) are not timed; one session, so waiting on other sessions\' locks is not timed.'};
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
    report.prepared = await rt.prepareReceiptTables(client, identifier);
    const s = identifier;
    report.tableRows = (await client.query(`SELECT
        (SELECT count(*)::int FROM ${s}.transaction_receipts) AS transaction_receipts,
        (SELECT count(*)::int FROM ${s}.calendar_events) AS calendar_events,
        (SELECT count(*)::int FROM ${s}.borrowing_returns) AS borrowing_returns,
        (SELECT count(*)::int FROM ${s}.audit_logs) AS audit_logs`)).rows[0];
    const requestId = await rt.chooseRequest(client, identifier);
    report.requestId = requestId;
    const base = await rt.sequenceBase(client, identifier);
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);
    save();
    const between = async () => { for (const t of WRITTEN) await client.query(`VACUUM ${s}.${t}`); };

    let state = null;
    const measure = async (key) => {
      const workload = workloadOf(key);
      await rt.vacuumReceiptTables(client, identifier);
      const entry = {state, workload: key, kind: workload.kind, k: workload.k, control: !!workload.control,
        samples: {original: [], app: []}, statements: {}, summary: {}, firstMs: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await runOnce(pool, identifier, base, requestId, variant, workload, {capture: true});
        await between();
      }
      // The same rows written and the same receipt returned, before anything is timed.
      assert.deepEqual(check.app.written, check.original.written, `${key}: rows written`);
      const written = check.original.written;
      assert.equal(written.receipts.length, 1, `${key}: one receipt`);
      assert.equal(written.audit.length, 1, `${key}: one audit row`);
      assert.ok(written.receipts.every(r => r.code_ok), `${key}: verification code`);
      entry.written = {calendar: written.calendar.length, receipts: written.receipts.length, audit: written.audit.length};
      entry.outputHash = digest(JSON.stringify(written));
      for (const variant of ['original', 'app']) { entry.statements[variant] = check[variant].statements; entry.firstMs[variant] = check[variant].ms; }
      entry.explain = {};
      for (const variant of ['original', 'app']) { entry.explain[variant] = await explainRun(pool, identifier, base, requestId, variant, workload); await between(); }
      await rt.vacuumReceiptTables(client, identifier);

      entry.repetitions = repetitions; entry.warmups = warmups;
      for (let i = 0; i < warmups; i++) for (const variant of ['original', 'app']) { await runOnce(pool, identifier, base, requestId, variant, workload); await between(); }
      for (let i = 0; i < repetitions; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const result = await runOnce(pool, identifier, base, requestId, variant, workload);
          assert.equal(result.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(result.ms);
          await between();
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} ${key.padEnd(10)} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(3)}ms app=${entry.summary.app.medianMs.toFixed(3)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`
        + `  server plan+exec ${(entry.explain.original.planningMs + entry.explain.original.executionMs).toFixed(2)}->${(entry.explain.app.planningMs + entry.explain.app.executionMs).toFixed(2)}ms`);
    };

    report.indexes = {};
    for (state of report.states) {
      await support.applyIndexState(client, schema, identifier, state);
      await client.query('RESET search_path');
      await rt.receiptIndexes(client, identifier);
      // The indexes the runs saw: the state's set plus receiptIndexes.
      report.indexes[state] = (await client.query('SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY tablename, indexname', [schema])).rows;
      for (const key of keys) await measure(key);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Receipt-and-calendar benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Receipt-and-calendar benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {runOnce, tail, WORKLOADS};
