"use strict";
// 2026-12-23 (round 9): the return path, round trips per call. Three pieces of code timed in the
// original form (returnPathBaseline.js, commit e51d4a9) and the round 9 form, called exactly as
// the app calls them, through one pooled connection, for a request of K items
// (SQL_BENCHMARK_ITEMS, default 1,2,3,10):
//   returnItems:     recording a return where every unit comes back good: per item an INSERT of
//                    the return line and a counter UPDATE (2K statements), against one of each (2).
//                    One item runs the original two statements;
//   returnIncidents: the same with one damaged unit per item, so each item also opens an
//                    accountability case (its INSERT, audit entry and notice: 3 statements, the same
//                    in both versions): 2K + 3K against 2 + 3K;
//   archive:         archiving the borrower's form (utils/borrowingDocumentArchive.js), run at every
//                    step of a request (professor authorization, verification, approval, release,
//                    return): advisory lock, document query, version query, INSERT (4) against the
//                    version read inside the document query (3). The document is the real form,
//                    built from the repository's template (about 5 MB, mostly embedded fonts).
// Each run is BEGIN -> the request built (untimed: a Borrowed request with its counters, and for
// the archive the signatures and three earlier versions) -> the timed call -> what it wrote
// checked on the first run -> ROLLBACK, so every run starts from the same rows; written tables
// are vacuumed between runs, outside the timing. Run under the live indexes and with
// migrations 050-052.
// Local database: the times have almost no network in them. The statement count of each run is
// recorded so the network share can be modelled (statements x round trip) in the report.
// From server/: node benchmarks/returnPath.js (disposable TEST_DATABASE_URL and
// SQL_BENCHMARK_ALLOW_DISPOSABLE=yes). Optional: SQL_BENCHMARK_SIZE (100000),
// SQL_BENCHMARK_REPETITIONS (30), SQL_BENCHMARK_WARMUPS (5).
require('dotenv').config({quiet: true});
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const PizZip = require('pizzip');
const {Client, Pool} = require('pg');
const {databaseConfig, random, summarize} = require('./commitmentSupport');
const support = require('./appQuerySupport');
const rp = require('./returnPathSupport');
const baseline = require('./returnPathBaseline');
const {recordReturnItems} = require('../controllers/borrowController');
const {archiveBorrowingDocument} = require('../utils/borrowingDocumentArchive');

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const entries = (buffer) => { const zip = new PizZip(buffer); return Object.fromEntries(Object.keys(zip.files).sort().map(name => [name, digest(Buffer.from(zip.files[name].asUint8Array()))])); };
const returned = (a, damaged) => a.items.map(item => ({inventoryId: item.inventoryId, goodQuantity: item.quantity - (damaged ? 1 : 0),
  damagedQuantity: damaged ? 1 : 0, missingQuantity: 0, conditionNote: damaged ? 'Cracked during the class' : ''}));
const returnCall = (a, damaged) => ({requestId: a.requestId, returnId: a.returnId, request: {user_id: a.userId}, user: a.user,
  items: returned(a, damaged), previous: new Map()});
const steps = {
  returnItems: {setup: (raw, s, a) => rp.buildRequest(raw, s, {...a, status: 'Borrowed'}),
    original: (c, a) => baseline.originalRecordReturnItems(c, returnCall(a, false)), app: (c, a) => recordReturnItems(c, returnCall(a, false))},
  returnIncidents: {setup: (raw, s, a) => rp.buildRequest(raw, s, {...a, status: 'Borrowed'}),
    original: (c, a) => baseline.originalRecordReturnItems(c, returnCall(a, true)), app: (c, a) => recordReturnItems(c, returnCall(a, true))},
  archive: {setup: (raw, s, a) => rp.buildArchivedRequest(raw, s, a, {priorArchives: 3}),
    original: (c, a) => baseline.originalArchiveBorrowingDocument(c, {requestId: a.requestId, state: 'finalized', actorId: a.staffId}),
    app: (c, a) => archiveBorrowingDocument(c, {requestId: a.requestId, state: 'finalized', actorId: a.staffId})},
};
const integer = (value, fallback, min, max) => {
  const n = value == null ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new TypeError('Invalid benchmark configuration');
  return n;
};
const list = (value, fallback, max) => (value || fallback).split(',').map(v => integer(v, 1, 1, max));

// What a run wrote: for a return, its rows (returnPathSupport.returnSnapshot); for an archive, the
// stored row without its id and the document's zip entries (zip headers carry the build time).
async function written(raw, identifier, step, before, a, result) {
  if (step !== 'archive') return rp.returnSnapshot(raw, identifier, before, a.items.map(i => i.inventoryId));
  const row = (await raw.query(`SELECT request_id::text, version, document_state, filename, mime_type, content, sha256, created_by, created_at = now() AS created_now
    FROM ${identifier}.borrowing_document_archives WHERE id = $1`, [result.id])).rows[0];
  assert.equal(row.sha256, digest(row.content), 'stored hash is the content\'s');
  const {content, sha256, ...rest} = row;
  return {row: rest, returnedVersion: result.version, returnedFilename: result.filename, bytes: content.length, entries: entries(content)};
}

// One run: BEGIN, untimed request setup, the timed call, an optional check of what it did, ROLLBACK.
async function once(pool, identifier, step, variant, args, capture = false) {
  const client = await rp.benchClient(pool, identifier);
  try {
    await client.raw.query('BEGIN');
    await steps[step].setup(client.raw, identifier, args);
    const before = capture ? await rp.marks(client.raw, identifier) : null;
    client.run.statements = 0;
    const started = performance.now();
    const result = await steps[step][variant](client, args);
    const ms = performance.now() - started;
    const statements = client.run.statements;
    const check = capture ? await written(client.raw, identifier, step, before, args, result) : null;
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
  const file = path.join(directory, `return-path-${stamp.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const sourceFiles = ['benchmarks/returnPath.js', 'benchmarks/returnPathSupport.js', 'benchmarks/returnPathBaseline.js', 'benchmarks/handoverSupport.js',
    'benchmarks/borrowWritePathSupport.js', 'benchmarks/appQuerySupport.js', 'controllers/borrowController.js', 'utils/borrowingDocumentArchive.js',
    'utils/auditLog.js', 'utils/notifications.js', 'generateBorrowerForm.js', 'templates/LOA-Borrowers-Form.docx', 'config/db.js'];
  const report = {status: 'running', startedAt: stamp, size, itemCounts, repetitions, warmups, orderSeed: 20261223,
    design: '{original code, round 9 code} x {live indexes, + migrations 050-052} x {return items, return items with incidents, archive} x {K items}',
    states: ['current', 'proposed'],
    measurement: 'client-observed wall time of the call (inside an open transaction; BEGIN, request setup and ROLLBACK untimed) on one pooled connection; statements counted per run; no EXPLAIN',
    repetitionRule: 'runs taking 1-5 s: at most 10 timed runs and 2 warm-ups; over 5 s: 3 runs and 1 warm-up',
    sourceHashes: Object.fromEntries(sourceFiles.map(f => [f, digest(fs.readFileSync(path.join(__dirname, '..', f)))])),
    runtime: {node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model},
    workloads: [], limits: 'Synthetic data; local database (loopback, no network latency, so the time to send the archived document is not in these times); ROLLBACK instead of COMMIT, so the commit (one per action in both versions) is not timed; bulk items only (the live database has no serialized assets); one session, so waiting on another session\'s locks is not measured.'};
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
    await rp.prepareReturnTables(client, identifier);
    const anchor = report.dataset.anchor;
    const s = identifier;
    pool = new Pool({...config, max: 1, statement_timeout: 600000});
    const pings = [];
    for (let i = 0; i < 205; i++) { const t = performance.now(); await pool.query('SELECT 1'); if (i >= 5) pings.push(performance.now() - t); }
    report.loopbackSelect1 = summarize(pings);

    // Inputs, fixed for the whole run: the first bulk items by id, and a request id past the data.
    const bulk = (await client.query(`SELECT id FROM ${s}.inventory WHERE tracking_type = 'bulk' ORDER BY id LIMIT 100`)).rows.map(r => Number(r.id));
    const requestId = Number((await client.query(`SELECT max(id) + 1 AS id FROM ${s}.borrow_requests`)).rows[0].id);
    const returnId = Number((await client.query(`SELECT coalesce(max(return_id), 0) + 1 AS id FROM ${s}.borrowing_return_items`)).rows[0].id);
    const userId = (await client.query(`SELECT user_id FROM ${s}.profiles WHERE role = 'student' ORDER BY user_id LIMIT 1`)).rows[0].user_id;
    const staff = (await client.query(`SELECT user_id, full_name FROM ${s}.profiles WHERE role = 'staff' ORDER BY user_id LIMIT 1`)).rows[0];
    const returnDate = new Date(Date.parse(anchor + 'T00:00:00Z') + 2 * 86400000).toISOString().slice(0, 10);
    const args = (k) => ({requestId, returnId, userId, staffId: staff.user_id, borrowDate: anchor, returnDate,
      user: {id: staff.user_id, email: 'staff@example.test', full_name: staff.full_name, role: 'staff'},
      items: bulk.slice(0, k).map((id, i) => ({inventoryId: id, quantity: 1 + (i % 3) + 1}))});
    report.inputs = {inventoryIds: bulk.slice(0, Math.max(...itemCounts)), requestId, returnId, borrowDate: anchor, returnDate,
      quantities: 'item i borrows 2 + (i mod 3) units; returnIncidents returns one of them damaged', archivePriorVersions: 3,
      templateBytes: fs.statSync(path.join(__dirname, '..', 'templates/LOA-Borrowers-Form.docx')).size};
    save();

    let state = null;
    const measure = async (step, k) => {
      const a = args(k);
      const entry = {state, step, items: k, samples: {original: [], app: []}, statements: {}, summary: {}};
      const check = {};
      for (const variant of ['original', 'app']) {
        check[variant] = await once(pool, identifier, step, variant, a, true);
        await rp.vacuumReturnTables(client, identifier);
      }
      // Same rows written (and, for the archive, the same document), before anything is timed.
      assert.deepEqual(check.app.check, check.original.check, `${step} ${k}: written rows differ`);
      entry.outputHash = digest(JSON.stringify(check.original.check));
      entry.written = step === 'archive' ? {version: check.app.check.row.version, documentBytes: check.app.check.bytes}
        : {returnLines: check.app.check.returnItems.length, cases: check.app.check.cases.length, notifications: check.app.check.notifications.length};
      for (const variant of ['original', 'app']) entry.statements[variant] = check[variant].statements;
      const slowest = Math.max(check.original.ms, check.app.ms);
      const reps = slowest > 5000 ? Math.min(repetitions, 3) : slowest > 1000 ? Math.min(repetitions, 10) : repetitions;
      const warm = slowest > 5000 ? Math.min(warmups, 1) : slowest > 1000 ? Math.min(warmups, 2) : warmups;
      entry.repetitions = reps; entry.warmups = warm;
      for (let i = 0; i < warm; i++) for (const variant of ['original', 'app']) { await once(pool, identifier, step, variant, a); await rp.vacuumReturnTables(client, identifier); }
      for (let i = 0; i < reps; i++) {
        for (const variant of rng() < 0.5 ? ['original', 'app'] : ['app', 'original']) {
          const run = await once(pool, identifier, step, variant, a);
          assert.equal(run.statements, entry.statements[variant], 'statement count changed between runs');
          entry.samples[variant].push(run.ms);
          await rp.vacuumReturnTables(client, identifier);
        }
      }
      for (const variant of ['original', 'app']) entry.summary[variant] = summarize(entry.samples[variant]);
      report.workloads.push(entry); save();
      console.log(`${state.padEnd(8)} ${step.padEnd(15)} K=${String(k).padEnd(3)} statements ${entry.statements.original}->${entry.statements.app}`
        + `  original=${entry.summary.original.medianMs.toFixed(3)}ms app=${entry.summary.app.medianMs.toFixed(3)}ms`
        + `  (${(entry.summary.original.medianMs / entry.summary.app.medianMs).toFixed(2)}x)`);
    };

    report.indexes = {};
    for (state of report.states) {
      report.indexes[state] = await support.applyIndexState(client, schema, identifier, state);
      await client.query('RESET search_path');
      await rp.createReturnIndexes(client, identifier);
      await rp.vacuumReturnTables(client, identifier);
      for (const step of Object.keys(steps)) for (const k of itemCounts) await measure(step, k);
    }
    report.status = 'completed';
  } catch (error) {
    report.status = 'failed';
    report.failure = {type: error.name, code: error.code || 'BENCHMARK_FAILED', message: String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]')};
    process.exitCode = 1;
    console.error('Return-path benchmark failed:', report.failure.message);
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
if (require.main === module) main().catch(error => { console.error('Return-path benchmark could not start:', error.code || error.name); process.exitCode = 1; });
module.exports = {steps, once};
