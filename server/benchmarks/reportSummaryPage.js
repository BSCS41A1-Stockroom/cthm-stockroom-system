"use strict";
// 2026-12-22: the whole GET /api/reports/summary database step, timed the way the controller
// runs it: six statements started together with Promise.all on a pg Pool.
//   pool of 1  = production on Vercel (config/db.js uses max 1 when serverless), so the
//                six statements queue on one connection and the page waits for their sum;
//   pool of 10 = a long-running server, where they run side by side and the page waits
//                for the slowest.
// From server/: node benchmarks/reportSummaryPage.js (disposable TEST_DATABASE_URL and
// SQL_BENCHMARK_ALLOW_DISPOSABLE=yes). Optional: SQL_BENCHMARK_SIZES (default 10000,100000),
// SQL_BENCHMARK_REPETITIONS (30), SQL_BENCHMARK_WARMUPS (5).
require('dotenv').config({quiet: true});
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Client, Pool} = require('pg');
const {databaseConfig, random, summarize} = require('./commitmentSupport');
const support = require('./appQuerySupport');
const {queries, appQuery} = require('../utils/reportSummaryQueries');

const names = ['summary', 'statuses', 'monthly', 'mostBorrowed', 'recent', 'upcoming'];
const sets = {original: names.map(n => queries[n].baseline), app: names.map(appQuery)};
const shift = (date, days) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const scenarios = [
  {name: 'Admin, year to date', params: d => [d.anchor.slice(0, 4) + '-01-01', d.anchor, null]},
  {name: 'Admin, last 30 days', params: d => [shift(d.anchor, -29), d.anchor, null]},
  {name: 'Staff (department 3), year to date', params: d => [d.anchor.slice(0, 4) + '-01-01', d.anchor, 3]},
];
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
// Exactly what the controller does: same statements, same parameters, started together.
const page = (pool, set, params) => Promise.all(set.map((sql, i) => pool.query(sql, names[i] === 'upcoming' ? [params[2]] : params)));

async function main() {
  const config = databaseConfig();
  const sizes = (process.env.SQL_BENCHMARK_SIZES || '10000,100000').split(',').map(v => integer(v, 10000, 100, 1000000));
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const rng = random(20261222);
  const stamp = new Date().toISOString();
  const directory = path.resolve(__dirname, '../../research/sql-results'); fs.mkdirSync(directory, {recursive: true});
  const file = path.join(directory, `report-page-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/reportSummaryPage.js', 'benchmarks/appQuerySupport.js', 'utils/reportSummaryQueries.js',
    'controllers/reportController.js', 'config/db.js', 'migrations/050_query_performance_indexes.sql', 'migrations/051_report_summary_indexes.sql'];
  const report = {status: 'running', startedAt: stamp, sizes, repetitions, warmups, orderSeed: 20261222, poolSizes: [1, 10],
    design: 'whole reports-summary page: {original six statements, app six statements} x {current indexes, + migrations 050 and 051} x {pool 1, pool 10}',
    measurement: 'client-observed wall time of Promise.all over the six statements (driver, queueing and transfer included); no EXPLAIN',
    sets: Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, s.map(digest)])),
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    datasets: [], workloads: [], limits: 'Synthetic data; one page request at a time; warm cache; local database (no network latency).'};
  const save = () => fs.writeFileSync(file, JSON.stringify(report, null, 1) + '\n');
  save();
  const client = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  let created = false;
  try {
    await client.connect();
    await client.query("SET statement_timeout='600s'");
    await support.createSchema(client, identifier); created = true; report.schema = schema;
    // The app's text with "public." pointed at the benchmark schema (the rest resolves by search_path).
    const bound = Object.fromEntries(Object.entries(sets).map(([k, set]) => [k, set.map(sql => sql.replaceAll('public.', identifier + '.'))]));
    for (const size of sizes) {
      const dataset = {size, ...await support.loadAppDataset(client, identifier, size)};
      report.datasets.push(dataset); save();
      for (const state of ['current', 'proposed']) {
        await support.applyIndexState(client, schema, identifier, state);
        for (const max of report.poolSizes) {
          const pool = new Pool({...config, max, options: `-c search_path=${identifier}`});
          try {
            for (const scenario of scenarios) {
              const params = scenario.params(dataset);
              const entry = {size, state, pool: max, scenario: scenario.name, params, samples: {original: [], app: []}, summary: {}};
              // Same output, statement by statement, before anything is timed.
              const out = {};
              for (const v of Object.keys(sets)) out[v] = (await page(pool, bound[v], params)).map(r => r.rows);
              assert.deepEqual(out.app, out.original, `${size} ${state} ${scenario.name}: results differ`);
              entry.outputHash = digest(JSON.stringify(out.original));
              for (let i = 0; i < warmups; i++) for (const v of Object.keys(sets)) await page(pool, bound[v], params);
              for (let i = 0; i < repetitions; i++) {
                for (const v of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
                  const t = performance.now(); await page(pool, bound[v], params); entry.samples[v].push(performance.now() - t);
                }
              }
              for (const v of Object.keys(sets)) entry.summary[v] = summarize(entry.samples[v]);
              report.workloads.push(entry); save();
              console.log(`${size} ${state.padEnd(8)} pool=${String(max).padEnd(2)} ${scenario.name.padEnd(34)} original=${entry.summary.original.medianMs.toFixed(1)}ms app=${entry.summary.app.medianMs.toFixed(1)}ms`);
            }
          } finally { await pool.end(); }
        }
      }
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Report page benchmark failed:', report.failure.message);
  } finally {
    if (created) await client.query(`DROP SCHEMA ${identifier} CASCADE`).then(() => { report.cleanup = 'synthetic schema dropped'; },
      () => { report.cleanup = 'drop failed; schema ' + schema + ' retained'; });
    await client.end().catch(() => {});
    report.finishedAt = new Date().toISOString(); save();
    console.log('Report: ' + file);
  }
}
if (require.main === module) main().catch(error => { console.error('Report page benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {sets, scenarios, page};
