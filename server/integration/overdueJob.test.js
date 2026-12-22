"use strict";
// Round 6 (2026-12-23): the set-based daily overdue job writes exactly what the original
// per-request loop wrote (benchmarks/overdueJobBaseline.js), on the benchmark schema, for a
// first detection, the next day and a same-day rerun, with edge cases added to the data.
// Run under the live indexes and with migrations 050-052. Run: npm run test:sql:job
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const job = require('../benchmarks/overdueJobSupport');
const baseline = require('../benchmarks/overdueJobBaseline');
const app = require('../controllers/overdueController');

const steps = {
  overdue: {original: baseline.processOverdueBorrowings, app: app.processOverdueBorrowings},
  deadlines: {original: baseline.processUpcomingDeadlines, app: app.processUpcomingDeadlines},
};

async function runBoth(pool, identifier, step) {
  const out = {};
  for (const variant of ['original', 'app']) {
    const instrumented = job.instrumentedPool(pool, identifier, 'rollback');
    instrumented.run.capture = true;
    const result = await steps[step][variant](instrumented);
    out[variant] = {result, snapshot: instrumented.run.snapshot, statements: instrumented.run.statements};
  }
  return out;
}

test('set-based overdue job writes exactly what the per-request job wrote', {
  skip: !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false,
}, async () => {
  const config = databaseConfig();
  const client = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  await client.connect();
  let pool;
  try {
    await support.createSchema(client, identifier);
    const dataset = await support.loadAppDataset(client, identifier, 3000);
    await support.applyIndexState(client, schema, identifier, 'current');
    await job.prepareJobTables(client, identifier);
    const anchor = dataset.anchor;
    const s = identifier;
    await job.setOverdueCount(client, identifier, anchor, 40);

    // Edge cases the rewrite has to preserve.
    const overdue = (await client.query(`SELECT id FROM ${s}.borrow_requests WHERE status='Borrowed' AND return_date < $1::date
      AND EXISTS (SELECT 1 FROM ${s}.borrow_request_items i WHERE i.request_id = borrow_requests.id) ORDER BY id`, [anchor])).rows.map(r => r.id);
    assert.ok(overdue.length >= 6, 'fixture needs overdue requests with items');
    const [noAccount, oneDay, fullyReturned, existingCase, duplicateItem, partialNotice] = overdue;
    // No student account and no name: no student notice; the staff message says "for null".
    await client.query(`UPDATE ${s}.borrow_requests SET user_id = NULL, student_name = NULL WHERE id = $1`, [noAccount]);
    // Exactly one day overdue: "1 day", singular.
    await client.query(`UPDATE ${s}.borrow_requests SET return_date = $1::date - 1 WHERE id = $2`, [anchor, oneDay]);
    // One item fully returned (no case for it), another over-returned.
    await client.query(`INSERT INTO ${s}.borrowing_return_items(return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, created_at)
      SELECT $1::bigint * 10 + 7, request_id, inventory_id, quantity, 0, 1, now() FROM ${s}.borrow_request_items WHERE request_id = $1`, [fullyReturned]);
    // A case already open for one item: the insert skips it and no audit row is written for it.
    const earlierCase = (await client.query(`INSERT INTO ${s}.accountability_cases(request_id, inventory_id, user_id, incident_type, affected_quantity, description)
      SELECT request_id, inventory_id, NULL, 'overdue', 1, 'opened earlier' FROM ${s}.borrow_request_items WHERE request_id = $1 ORDER BY inventory_id LIMIT 1
      RETURNING inventory_id::text`, [existingCase])).rows[0].inventory_id;
    // The same item twice on one request: the second case conflicts in both versions.
    await client.query(`INSERT INTO ${s}.borrow_request_items(request_id, inventory_id, quantity)
      SELECT request_id, inventory_id, 2 FROM ${s}.borrow_request_items WHERE request_id = $1 ORDER BY inventory_id LIMIT 1`, [duplicateItem]);
    // A request with no items (every 997th has none): notices and audit, but no case.
    await client.query(`UPDATE ${s}.borrow_requests SET status = 'Borrowed', return_date = $1::date - 3 WHERE id = 997`, [anchor]);
    // Today's notice already sent to one staff member for one request.
    const staff = (await client.query(`SELECT user_id FROM ${s}.profiles WHERE role = 'admin' ORDER BY user_id LIMIT 1`)).rows[0].user_id;
    await client.query(`INSERT INTO ${s}.notifications(recipient_user_id, type, title, message, related_path, entity_type, entity_id, notification_key)
      VALUES ($1::uuid, 'borrowing_overdue', 'Overdue borrowing detected', 'sent earlier', '/admin/requests', 'borrowing_request', $2::text,
              'overdue:' || $2::text || ':' || $3::text || ':staff:' || $1::uuid)`, [staff, partialNotice, anchor]);
    // Due-date reminders on the day and ahead of it.
    await client.query(`UPDATE ${s}.calendar_events SET event_date = $1::date WHERE event_type = 'return_due' AND borrow_request_id IN (
      SELECT id FROM ${s}.borrow_requests WHERE status = 'Borrowed' AND return_date >= $1::date ORDER BY id LIMIT 3)`, [anchor]);
    for (const t of ['borrow_requests', 'borrow_request_items', 'borrowing_return_items', 'calendar_events', 'accountability_cases', 'notifications'])
      await client.query(`VACUUM (ANALYZE) ${s}.${t}`);
    const base = await job.marks(client, identifier);

    pool = new Pool({...config, max: 1});
    const facts = await job.counts(client, identifier, anchor);
    assert.ok(facts.active_staff > 2 && facts.due_within_3_days > 3, 'fixture lacks staff or reminders');

    const check = (out, label) => {
      assert.deepEqual(out.app.result, out.original.result, `${label}: return value differs`);
      assert.deepEqual(out.app.snapshot, out.original.snapshot, `${label}: written rows differ`);
    };

    // Both index states: live, and with migrations 050-052 (050 adds the item index the
    // original's per-request case insert uses). Each starts from the fixture as committed.
    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(client, schema, identifier, state);
      await job.jobIndexes(client, identifier);
      await job.resetJobState(client, identifier, base);
      // Day 1: first detection.
      const first = await runBoth(pool, identifier, 'overdue');
      check(first, `${state} first detection`);
      const snap = first.app.snapshot;
      assert.equal(first.app.result.processed, facts.overdue);
      assert.ok(snap.cases.length > 0 && snap.audit.some(a => a.action === 'accountability_case_created'));
      assert.ok(snap.audit.every(a => a.case_number_matches !== false));
      assert.ok(snap.notifications.some(n => n.message === `BR-${String(oneDay).padStart(3, '0')} is 1 day overdue. Please return all outstanding items.`));
      assert.ok(snap.notifications.some(n => n.message.startsWith(`BR-${String(noAccount).padStart(3, '0')} for null is `)));
      assert.equal(snap.notifications.filter(n => n.entity_id === String(noAccount) && n.notification_key.includes(':student:')).length, 0);
      assert.equal(snap.cases.filter(c => c.request_id === String(fullyReturned)).length, 0);
      assert.equal(snap.cases.filter(c => c.request_id === '997').length, 0);
      assert.ok(snap.audit.some(a => a.action === 'borrowing_overdue_detected' && a.entity === '997'));
      assert.equal(snap.cases.filter(c => c.request_id === String(existingCase) && c.inventory_id === earlierCase).length, 0);
      assert.equal(snap.audit.filter(a => a.entity === `${existingCase}:${earlierCase}`).length, 0);
      assert.ok(snap.cases.some(c => c.request_id === String(existingCase)), 'the other items of that request still get cases');
      assert.equal(snap.cases.filter(c => c.request_id === String(duplicateItem)).length,
        new Set(snap.cases.filter(c => c.request_id === String(duplicateItem)).map(c => c.inventory_id)).size);
      assert.equal(first.app.result.notificationsCreated, snap.notifications.length);
      // The set-based job sends a fixed number of statements; the original sends more per request.
      assert.ok(first.app.statements <= 7, `app sent ${first.app.statements} statements`);
      assert.ok(first.original.statements > 41 * 3, `original sent ${first.original.statements} statements`);

      // Commit one real run, then the next day (today's overdue notices gone) and a rerun.
      await app.processOverdueBorrowings(job.instrumentedPool(pool, identifier, 'commit'));
      const committed = await job.counts(client, identifier, anchor);
      assert.equal(committed.first_detection, 0);
      await job.dropTodaysOverdueNotices(client, identifier, base);
      const nextDay = await runBoth(pool, identifier, 'overdue');
      check(nextDay, `${state} next day`);
      assert.equal(nextDay.app.snapshot.cases.length, 0);
      assert.equal(nextDay.app.snapshot.audit.length, 0);
      assert.ok(nextDay.app.result.notificationsCreated > 0);
      assert.ok(nextDay.app.statements <= 6);

      await app.processOverdueBorrowings(job.instrumentedPool(pool, identifier, 'commit'));
      const rerun = await runBoth(pool, identifier, 'overdue');
      check(rerun, `${state} same-day rerun`);
      assert.equal(rerun.app.result.notificationsCreated, 0);

      // Deadline reminders: first run and a same-day rerun.
      const reminders = await runBoth(pool, identifier, 'deadlines');
      check(reminders, `${state} deadline reminders`);
      assert.ok(reminders.app.result.notificationsCreated > 3);
      assert.ok(reminders.app.snapshot.notifications.some(n => n.title === 'Borrowing due today'));
      assert.ok(reminders.app.snapshot.notifications.some(n => n.title === 'Borrowing return reminder'));
      assert.ok(reminders.app.statements <= 5);
      await app.processUpcomingDeadlines(job.instrumentedPool(pool, identifier, 'commit'));
      const reminderRerun = await runBoth(pool, identifier, 'deadlines');
      check(reminderRerun, `${state} deadline rerun`);
      assert.equal(reminderRerun.app.result.notificationsCreated, 0);
    }

    // Nothing overdue and nothing due: both versions write nothing.
    await job.resetJobState(client, identifier, base);
    await job.setOverdueCount(client, identifier, anchor, 0);
    await client.query(`UPDATE ${s}.borrow_requests SET status = 'Returned' WHERE id = 997`);
    await client.query(`UPDATE ${s}.calendar_events SET event_date = event_date + 30 WHERE event_type = 'return_due' AND event_date BETWEEN $1::date AND $1::date + 3`, [anchor]);
    for (const step of ['overdue', 'deadlines']) {
      const none = await runBoth(pool, identifier, step);
      check(none, `${step} with nothing to do`);
      assert.equal(none.app.result.processed, 0);
      assert.ok(none.app.statements <= 4);
    }
  } finally {
    if (pool) await pool.end();
    await client.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await client.end();
  }
});
