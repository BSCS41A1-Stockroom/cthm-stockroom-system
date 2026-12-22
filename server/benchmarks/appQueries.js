"use strict";
// 2026-12-22 query experiments: borrowing list, notifications, audit log, deadline reminders,
// reports summary (round 3), the calendar event feed (round 4) and the reads the browser makes
// through Supabase under row-level security (round 5).
// From server/: node benchmarks/appQueries.js  (disposable TEST_DATABASE_URL and
// SQL_BENCHMARK_ALLOW_DISPOSABLE=yes, like the other harnesses). Optional:
// SQL_BENCHMARK_SIZES (default 1000,10000,100000), SQL_BENCHMARK_REPETITIONS (30),
// SQL_BENCHMARK_WARMUPS (5), SQL_BENCHMARK_EXPERIMENTS (comma list of keys below).
//
// Design: every workload is measured as a 2x2 grid
//   {original SQL, optimized SQL} x {indexes and policies the live database has, + migrations 050-053}
// on the same data, so the effect of the rewrite and the effect of the indexes (or, for the
// RLS experiments, the policies) can be told apart. Results must be identical in every cell
// before anything is timed.
require('dotenv').config({quiet: true});
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const {performance} = require('node:perf_hooks');
const {Client} = require('pg');
const {databaseConfig, random, summarize} = require('./commitmentSupport');
const support = require('./appQuerySupport');

const uuidOf = (text) => { const h = crypto.createHash('md5').update(text).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`; };
const users = {student: uuidOf('student-7'), professor: uuidOf('professor-3'), staff: uuidOf('staff-2'),
  admin0: uuidOf('admin-0'), admin1: uuidOf('admin-1'), nobody: uuidOf('nobody')};

const experiments = [
  {key: 'borrow-list', module: 'borrowRequestListQueries', title: 'Borrowing request list', scenarios: [
    {name: 'Student (own requests)', params: [true, users.student, false, false, null]},
    {name: 'Professor (assigned requests)', params: [false, users.professor, true, false, null]},
    {name: 'Staff (one department)', params: [false, users.staff, false, true, 3]},
    {name: 'Admin (all requests)', params: [false, users.admin0, false, false, null]},
  ]},
  {key: 'notifications', module: 'notificationQueries', title: 'Notification list', scenarios: [
    {name: 'Admin, 5% unread', params: [users.admin0]},
    {name: 'Admin, all unread', params: [users.admin1]},
    {name: 'Student', params: [users.student]},
    {name: 'User with no notifications', params: [users.nobody]},
  ]},
  {key: 'audit-log', module: 'auditLogQueries', title: 'Audit log page',
    // Same choice as the app (auditQueryFor): the search form when a search text is given.
    optimizedKey: (params) => params[2] ? 'optimizedSearch' : 'optimized', scenarios: [
    {name: 'Page 1, no filter', params: ['', '', '', 25, 0]},
    {name: 'Page 200, no filter', params: ['', '', '', 25, 4975]},
    {name: 'Action filter, page 1', params: ['borrowing_request_approved', '', '', 25, 0]},
    {name: 'Search text, page 1', params: ['', '', 'Student 12', 25, 0]},
  ]},
  {key: 'deadline-reminders', module: 'deadlineReminderQueries', title: 'Return-deadline reminders', scenarios: [
    {name: 'Daily job', params: []},
  ]},
  // 2026-12-22: reports summary (GET /api/reports/summary). Dates are relative to the dataset's
  // anchor (Manila "today" when it was loaded); 1830 days = the report's five-year limit.
  ...[['summary', 'Reports summary: totals'], ['monthly', 'Reports summary: monthly chart'],
      ['recent', 'Reports summary: recent requests']].map(([name, title]) => ({
    key: 'report-' + name, module: 'reportSummaryQueries', title, pick: m => m.queries[name], scenarios: [
      {name: 'Admin, year to date', params: d => [d.anchor.slice(0, 4) + '-01-01', d.anchor, null]},
      {name: 'Admin, last 30 days', params: d => [shiftDate(d.anchor, -29), d.anchor, null]},
      {name: 'Staff (department 3), year to date', params: d => [d.anchor.slice(0, 4) + '-01-01', d.anchor, 3]},
      {name: 'Admin, five-year maximum', params: d => [shiftDate(d.anchor, -1830), d.anchor, null]},
    ]})),
  {key: 'report-upcoming', module: 'reportSummaryQueries', title: 'Reports summary: upcoming borrowings', pick: m => m.queries.upcoming, scenarios: [
    {name: 'Admin', params: [null]},
    {name: 'Staff (department 3)', params: [3]},
  ]},
  // 2026-12-22 round 4: calendar event feed (GET /api/calendar/events, professor pages).
  // Parameters [staff scope, department, from, to]. The original takes only the first two and
  // returns every event; the windowed query must return exactly the original's rows inside the
  // window (checked against the module's reference query). The calendar asks from the Sunday
  // of the week holding the 1st of the shown month (week view); the dashboard from today.
  {key: 'calendar-events', module: 'calendarEventQueries', title: 'Calendar event feed', windowed: true,
    baselineParams: (params) => params.slice(0, 2), scenarios: [
    {name: 'Professor dashboard (from today)', params: d => [false, 3, d.anchor, null]},
    {name: 'Professor calendar, this month', params: d => [false, 3, calendarFrom(d.anchor, 0), null]},
    {name: 'Professor calendar, 6 months back', params: d => [false, 3, calendarFrom(d.anchor, -6), null]},
    {name: 'Staff (department 3), this month', params: d => [true, 3, calendarFrom(d.anchor, 0), null]},
    {name: 'No window (unchanged call)', params: [false, 3, null, null]},
    {name: 'Staff (department 3), no window', params: [true, 3, null, null]},
  ]},
  // 2026-12-22 round 5: reads the browser makes directly through Supabase (PostgREST), run as
  // the signed-in user so each table's row-level security policy filters every row. Index state
  // "proposed" also installs migration 053's policies (helper calls as InitPlans).
  {key: 'rls-calendar', dir: 'benchmarks', module: 'postgrestReads', title: 'Student and admin calendars (Supabase read)', rls: true,
    windowed: true, pick: m => m.calendar, pickReference: m => m.calendarReference, baselineParams: () => [], scenarios: [
    {name: 'Student calendar, this month', user: 'student', params: d => [calendarFrom(d.anchor, 0)]},
    {name: 'Student calendar, 6 months back', user: 'student', params: d => [calendarFrom(d.anchor, -6)]},
    {name: 'Staff calendar, this month', user: 'staff', params: d => [calendarFrom(d.anchor, 0)]},
    {name: 'Admin calendar, this month', user: 'admin0', params: d => [calendarFrom(d.anchor, 0)]},
    {name: 'Admin calendar, 6 months back', user: 'admin0', params: d => [calendarFrom(d.anchor, -6)]},
  ]},
  {key: 'rls-inventory', dir: 'benchmarks', module: 'postgrestReads', title: 'Inventory list (Supabase read)', rls: true, pick: m => m.inventory, scenarios: [
    {name: 'Student', user: 'student', params: []},
    {name: 'Staff (department 3)', user: 'staff', params: []},
    {name: 'Admin', user: 'admin0', params: []},
  ]},
  {key: 'rls-rooms', dir: 'benchmarks', module: 'postgrestReads', title: 'Active rooms (Supabase read)', rls: true, pick: m => m.rooms, scenarios: [
    {name: 'Staff (department 3)', user: 'staff', params: [true]},
    {name: 'Admin', user: 'admin0', params: [true]},
  ]},
  {key: 'rls-profile', dir: 'benchmarks', module: 'postgrestReads', title: 'Own profile at sign-in (Supabase read)', rls: true, pick: m => m.profile, scenarios: [
    {name: 'Student', user: 'student', params: [users.student]},
    {name: 'Admin', user: 'admin0', params: [users.admin0]},
  ]},
];
for (const e of experiments) {
  const m = require(`../${e.dir || 'utils'}/${e.module}`); e.queries = e.pick ? e.pick(m) : m.queries;
  if (e.windowed) e.reference = e.pickReference ? e.pickReference(m) : m.reference;
}
// RLS reads return one row holding the JSON body (PostgREST); compare and count its rows.
// Rows with equal sort keys may come out in any order, so they are compared sorted by id.
const bodyOf = (e, rows) => e.rls ? [...rows[0].body].sort((a, b) => String(a.id ?? a.user_id).localeCompare(String(b.id ?? b.user_id), 'en', {numeric: true})) : rows;
const rowCount = (e, rows) => e.rls ? Number(rows[0].page_total) : rows.length;
// Sign in as the scenario's user for an RLS workload, as PostgREST does for each request.
async function signIn(client, user) {
  await client.query(`SET ROLE ${support.rlsRole}`);
  await client.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({sub: users[user], role: 'authenticated'})]);
}
async function signOut(client) {
  await client.query('RESET ROLE');
  await client.query("SELECT set_config('request.jwt.claims', '', false)");
}
function shiftDate(date, days) { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
// Sunday of the week that holds the 1st of the month `months` away from `date` (what the
// professor calendar asks for), but never later than `date` itself.
function calendarFrom(date, months) {
  const d = new Date(date.slice(0, 7) + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  const from = d.toISOString().slice(0, 10); return from < date ? from : date;
}
// Scenario parameters are fixed values or a function of the loaded dataset (its anchor date).
const paramsFor = (scenario, dataset) => typeof scenario.params === 'function' ? scenario.params(dataset) : scenario.params;
// SQL that a cell runs: the original, or the optimized form the app would pick for these parameters.
const sqlFor = (e, v, params) => v === 'baseline' ? e.queries.baseline : e.queries[e.optimizedKey ? e.optimizedKey(params) : 'optimized'];
// Parameters that a cell passes: the original may take fewer than the optimized form.
const paramsOf = (e, v, params) => v === 'baseline' && e.baselineParams ? e.baselineParams(params) : params;
const variants = ['baseline', 'optimized'];
const states = ['current', 'proposed'];
const CHECK_TIMEOUT = '60s';

function integer(value, fallback, min, max) {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
}
function shuffled(names, rng) {
  const a = [...names];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// Slow cells get fewer repetitions; the count used is stored with every workload.
function budget(checkMs, repetitions, warmups) {
  if (checkMs < 1000) return {repetitions, warmups, plans: 3};
  if (checkMs < 5000) return {repetitions: Math.min(repetitions, 10), warmups: Math.min(warmups, 2), plans: 3};
  return {repetitions: Math.min(repetitions, 3), warmups: Math.min(warmups, 1), plans: 1};
}
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');

async function main() {
  databaseConfig();
  const sizes = (process.env.SQL_BENCHMARK_SIZES || '1000,10000,100000').split(',').map(v => integer(v, 1000, 100, 1000000));
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const only = (process.env.SQL_BENCHMARK_EXPERIMENTS || '').split(',').filter(Boolean);
  const selected = experiments.filter(e => !only.length || only.includes(e.key));
  if (!selected.length) throw new TypeError('No experiments selected');
  const rng = random(20261222);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `app-queries-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/appQueries.js', 'benchmarks/appQuerySupport.js', 'benchmarks/commitmentSupport.js',
    ...support.migrationFiles.filter(f => fs.existsSync(f)).map(f => 'migrations/' + path.basename(f)),
    ...(selected.some(e => e.rls) ? ['migrations/' + path.basename(support.policyMigrationFile)] : []),
    ...new Set(selected.map(e => `${e.dir || 'utils'}/${e.module}.js`))];
  const report = {status: 'running', startedAt: stamp, tableMode: 'permanent', sizes, repetitions, warmups, orderSeed: 20261222,
    design: '2x2 per workload: {baseline, optimized} x {current live indexes and policies, + proposed migrations (050, 051, 052 indexes; 053 policies)}; same data and parameters',
    measurement: 'client-observed latency (includes driver and result transfer) plus separately repeated EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) server execution time',
    repetitionPolicy: 'check run < 1 s: full repetitions; 1-5 s: at most 10 (2 warm-ups); > 5 s: at most 3 (1 warm-up); > 60 s: recorded as timeout, not timed',
    transactionMode: 'autocommit: every timed statement is its own transaction, as in the app',
    cachePolicy: 'warm; VACUUM ANALYZE after loading and after every index change; no cold-cache claim',
    users, experiments: selected.map(e => ({key: e.key, title: e.title, module: `server/${e.dir || 'utils'}/${e.module}.js`, scenarios: e.scenarios,
      windowed: Boolean(e.windowed), rls: Boolean(e.rls), reference: e.reference || null,
      queries: Object.fromEntries(Object.keys(e.queries).map(v => [v, {sql: e.queries[v], sha256: digest(e.queries[v].replaceAll('\r\n', '\n'))}]))})),
    currentIndexes: support.currentIndexes, proposedIndexes: support.proposedIndexes(),
    ...(selected.some(e => e.rls) ? {rlsRole: support.rlsRole, livePolicies: support.livePolicyStatements(), proposedPolicies: support.proposedPolicies()} : {}),
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, hostMemoryBytes: os.totalmem()},
    datasets: [], workloads: [],
    limits: 'Synthetic data; only the columns these queries read; single connection; warm cache; no concurrent users; no production rollout.'};
  const save = () => fs.writeFileSync(file, JSON.stringify(report, null, 1) + '\n');
  save();
  const client = new Client(databaseConfig());
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  let created = false;
  try {
    await client.connect();
    await client.query("SET statement_timeout='600s'; SET lock_timeout='5s'");
    await support.createSchema(client, identifier); created = true; report.schema = schema;
    report.database = (await client.query(`SELECT version() AS version, current_setting('work_mem') AS work_mem,
      current_setting('shared_buffers') AS shared_buffers, current_setting('max_parallel_workers_per_gather') AS max_parallel_workers_per_gather,
      current_setting('jit') AS jit, current_setting('random_page_cost') AS random_page_cost,
      current_setting('effective_cache_size') AS effective_cache_size, current_setting('plan_cache_mode') AS plan_cache_mode,
      current_setting('TimeZone') AS timezone`)).rows[0];
    save();
    const bind = (sql) => sql.replaceAll('public.', identifier + '.');
    for (const size of sizes) {
      const dataset = {size, ...await support.loadAppDataset(client, identifier, size), states: {}};
      report.datasets.push(dataset); save();
      console.log(`Loaded ${size}: ${JSON.stringify(dataset.counts)}`);
      for (const state of states) {
        const indexes = await support.applyIndexState(client, schema, identifier, state);
        dataset.states[state] = {indexes, storage: await support.storage(client, schema)};
        if (selected.some(e => e.rls)) dataset.states[state].policies = await support.applyPolicyState(client, schema, identifier, state);
        save();
        for (const experiment of selected) for (const scenario of experiment.scenarios) {
          const params = paramsFor(scenario, dataset);
          const entry = {size, state, experiment: experiment.key, scenario: scenario.name, params, ...(experiment.rls ? {user: scenario.user} : {}),
            optimizedSql: experiment.optimizedKey ? experiment.optimizedKey(params) : 'optimized',
            status: {}, checkMs: {}, rows: {}, bytes: {}, outputHash: {}, budget: {}, samples: {}, order: [], summary: {}, server: {}, plans: {}};
          report.workloads.push(entry);
          // Autocommit, as the app runs these statements. Inside an explicit transaction the
          // previous statement's unnamed portal (and its sort/window buffers and temp files)
          // is released only when the next statement is bound, so part of one query's cost
          // would be charged to whichever query runs next (measured: about +5 ms).
          await client.query(`SET search_path TO ${identifier}`);
          if (experiment.rls) await signIn(client, scenario.user);
          try {
            const run = (v) => client.query(bind(sqlFor(experiment, v, params)), paramsOf(experiment, v, params));
            const results = {};
            // Correctness gate (also decides the repetition budget). A timeout is a result.
            for (const v of variants) {
              await client.query(`SET statement_timeout='${CHECK_TIMEOUT}'`);
              const t = performance.now();
              try {
                results[v] = (await run(v)).rows; entry.checkMs[v] = performance.now() - t; entry.status[v] = 'completed';
              } catch (error) {
                if (error.code !== '57014') throw error;
                entry.status[v] = 'timeout'; entry.checkMs[v] = null;
              }
              // Response size as the API sends it (JSON of the rows).
              if (results[v]) {
                entry.rows[v] = rowCount(experiment, results[v]);
                entry.bytes[v] = Buffer.byteLength(JSON.stringify(experiment.rls ? results[v][0].body : results[v]));
                entry.outputHash[v] = digest(JSON.stringify(bodyOf(experiment, results[v])));
              }
            }
            await client.query("SET statement_timeout='600s'");
            if (experiment.reference) {
              // Windowed: the optimized rows must be exactly the original's rows inside the window.
              const expected = (await client.query(bind(experiment.reference), params)).rows;
              entry.referenceRows = rowCount(experiment, expected);
              if (results.optimized) assert.deepEqual(bodyOf(experiment, results.optimized), bodyOf(experiment, expected), `${experiment.key} / ${scenario.name}: windowed results differ from the original's rows in the window`);
              entry.equivalent = Boolean(results.optimized);
            } else {
              if (results.baseline && results.optimized) assert.deepEqual(bodyOf(experiment, results.optimized), bodyOf(experiment, results.baseline), `${experiment.key} / ${scenario.name}: results differ`);
              entry.equivalent = Boolean(results.baseline && results.optimized);
            }
            const active = variants.filter(v => entry.status[v] === 'completed');
            for (const v of active) { entry.budget[v] = budget(entry.checkMs[v], repetitions, warmups); entry.samples[v] = []; }
            const warm = Object.fromEntries(active.map(v => [v, 0]));
            while (active.some(v => warm[v] < entry.budget[v].warmups))
              for (const v of shuffled(active.filter(x => warm[x] < entry.budget[x].warmups), rng)) { await run(v); warm[v]++; }
            while (active.some(v => entry.samples[v].length < entry.budget[v].repetitions)) {
              const order = shuffled(active.filter(v => entry.samples[v].length < entry.budget[v].repetitions), rng);
              entry.order.push(order);
              for (const v of order) { const t = performance.now(); await run(v); entry.samples[v].push(performance.now() - t); }
            }
            for (const v of active) entry.summary[v] = summarize(entry.samples[v]);
            // EXPLAIN after timing, so instrumentation never slows the timed runs.
            for (const v of active) {
              entry.server[v] = {executionMs: [], planningMs: []};
              for (let i = 0; i < entry.budget[v].plans; i++) {
                const plan = (await client.query('EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' + bind(sqlFor(experiment, v, params)), paramsOf(experiment, v, params))).rows[0]['QUERY PLAN'][0];
                entry.server[v].executionMs.push(plan['Execution Time']); entry.server[v].planningMs.push(plan['Planning Time']);
                if (i === 0) entry.plans[v] = plan;
              }
              entry.server[v].executionSummary = summarize(entry.server[v].executionMs);
            }
          } finally {
            await client.query("SET statement_timeout='600s'");
            if (experiment.rls) await signOut(client);
          }
          save();
          const fmt = v => entry.status[v] === 'timeout' ? 'timeout' : `${entry.summary[v].medianMs.toFixed(2)}ms/${entry.server[v].executionSummary.medianMs.toFixed(2)}ms`;
          const rows = experiment.windowed ? `${entry.rows.baseline}->${entry.rows.optimized}` : entry.rows.baseline ?? entry.rows.optimized;
          console.log(`${size} ${state.padEnd(8)} ${experiment.key.padEnd(18)} ${scenario.name.padEnd(34)} rows=${rows} base=${fmt('baseline')} opt=${fmt('optimized')}`);
        }
      }
      // Every cell that finished, in both index states, must have produced the same output
      // (for windowed experiments: the same output per variant; the original returns more rows).
      for (const experiment of selected) for (const scenario of experiment.scenarios) {
        const cells = report.workloads.filter(w => w.size === size && w.experiment === experiment.key && w.scenario === scenario.name);
        for (const group of experiment.windowed ? variants.map(v => cells.map(w => w.outputHash[v])) : [cells.flatMap(w => Object.values(w.outputHash))]) {
          const hashes = new Set(group.filter(Boolean));
          assert.ok(hashes.size <= 1, `${size} ${experiment.key} / ${scenario.name}: outputs differ between index states`);
        }
      }
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('App query benchmark failed:', report.failure.message);
  } finally {
    if (created && process.env.SQL_BENCHMARK_KEEP_SCHEMA !== 'yes') {
      await client.query('ROLLBACK').catch(() => {});
      await client.query(`DROP SCHEMA ${identifier} CASCADE`).then(() => { report.cleanup = 'synthetic schema dropped'; },
        () => { report.cleanup = 'drop failed; schema ' + schema + ' retained'; });
    }
    await client.end().catch(() => {});
    report.finishedAt = new Date().toISOString(); save();
    console.log('Report: ' + file);
  }
}
if (require.main === module) main().catch(error => { console.error('App query benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {experiments, users, budget, sqlFor, paramsOf, calendarFrom, bodyOf, rowCount, signIn, signOut};
