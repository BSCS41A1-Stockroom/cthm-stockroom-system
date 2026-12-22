"use strict";
// Round 10 (2026-12-23): the round 10 code does what the original code did
// (benchmarks/actionOverheadBaseline.js), on the benchmark schema, under the live indexes and
// with migrations 050-052:
//   - the lazy expiry (expireDueRequests) commits the same rows as processExpiredRequests:
//     nothing when no request is due, in 1 statement instead of 4; the same expired requests,
//     released reservations, deleted events, notices and audit entries when some are due, in one
//     statement more; and it also does nothing while another session holds the expiry lock;
//   - notifyAll writes the same notices to the same recipients, in notice order, as the
//     notifyUser / notifyRoles / notifyDepartmentRole calls it replaces, in 1 statement instead of
//     one per notice; it skips the same notices, fails on the same input, and sends one notice
//     with the original statement.
// Run: npm run test:sql:overhead
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const job = require('../benchmarks/overdueJobSupport');
const ao = require('../benchmarks/actionOverheadSupport');
const baseline = require('../benchmarks/actionOverheadBaseline');
const {expireDueRequests} = require('../controllers/overdueController');
const {notifyAll} = require('../utils/notifications');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;
const EXPIRY_LOCK = "SELECT pg_advisory_xact_lock(hashtextextended('request-expiration', 0))";

test('round 10 lazy expiry and batched notices write what the original code wrote', {skip}, async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  const s = identifier;
  await admin.connect();
  let pool;
  try {
    await support.createSchema(admin, identifier);
    await support.loadAppDataset(admin, identifier, 3000);
    await ao.prepareOverheadTables(admin, identifier);
    pool = new Pool({...config, max: 4});
    const one = async (sql) => (await admin.query(sql)).rows[0];
    const studentId = (await one(`SELECT user_id FROM ${s}.profiles WHERE role = 'student' AND is_active ORDER BY user_id LIMIT 1`)).user_id;
    const professorId = (await one(`SELECT user_id FROM ${s}.profiles WHERE role = 'professor' AND is_active ORDER BY user_id LIMIT 1`)).user_id;
    const departmentId = (await one(`SELECT department_id::text AS id FROM ${s}.profiles WHERE role = 'staff' AND is_active
      GROUP BY department_id ORDER BY department_id LIMIT 1`)).id;
    const idleDepartment = (await one(`SELECT department_id::text AS id FROM ${s}.profiles WHERE role = 'staff'
      GROUP BY department_id HAVING bool_and(NOT is_active) ORDER BY department_id LIMIT 1`))?.id ?? null;
    const counts = await one(`SELECT count(*) FILTER (WHERE role = 'admin' AND is_active)::int AS admins,
      count(*) FILTER (WHERE role = 'professor' AND NOT is_active)::int AS inactive_professors FROM ${s}.profiles`);
    assert.ok(counts.admins >= 2, 'fixture: several active admins, so a role notice has several recipients');
    assert.ok(counts.inactive_professors >= 1, 'fixture: an inactive professor, who must not be notified');
    assert.ok(idleDepartment, 'fixture: a department whose staff are all inactive');
    const sets = ao.noticeSets({studentId, professorId, departmentId, requestId: 4242});

    // ---- Lazy expiry ----
    async function expiry(variant) {
      const instrumented = ao.instrumentedPool(pool, identifier);
      let result = null; let error = null;
      try { result = await (variant === 'original' ? baseline.originalExpiry(instrumented) : expireDueRequests(instrumented)); } catch (e) { error = e.message; }
      return {result, error, ...instrumented.run};
    }
    const empty = {requests: [], inventory: [], events: 0, notifications: [], audit: []};

    // ---- Notices ----
    // One run on its own connection, inside a transaction that is rolled back: what it wrote and
    // the statements it sent (their text too, to check that one notice keeps its statement).
    async function notices(variant, list, setup = null) {
      const client = await ao.benchClient(pool, identifier);
      const sent = [];
      const traced = {query(sql, values) { sent.push(sql); return client.query(sql, values); }};
      try {
        await client.raw.query('BEGIN');
        if (setup) await client.raw.query(setup);
        const before = await ao.marks(client.raw, identifier);
        let error = null;
        try { await (variant === 'original' ? baseline.originalNotices(traced, list) : notifyAll(traced, list)); } catch (e) { error = e; }
        const written = error ? null : await ao.noticeSnapshot(client.raw, identifier, before);
        return {error, written, sent};
      } finally { await client.raw.query('ROLLBACK').catch(() => {}); await client.release(); }
    }
    const withoutRecipient = (rows) => rows.map(({recipient_user_id, ...rest}) => rest);
    async function sameNotices(name, list, expectedStatements, setup = null) {
      const original = await notices('original', list, setup);
      const app = await notices('app', list, setup);
      assert.equal(app.error?.message ?? null, original.error?.message ?? null, `${name}: error`);
      if (!original.error) {
        assert.deepEqual(app.written.set, original.written.set, `${name}: the same notices to the same recipients`);
        // In id order: each notice's rows come in notice order (within one role's recipients the
        // order is the plan's in both versions, and only the recipient differs between those rows).
        assert.deepEqual(withoutRecipient(app.written.rows), withoutRecipient(original.written.rows), `${name}: notice order`);
      }
      if (expectedStatements) assert.deepEqual([original.sent.length, app.sent.length], expectedStatements, `${name}: statements`);
      return {original, app};
    }

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await job.jobIndexes(admin, identifier);
      await ao.vacuumOverheadTables(admin, identifier);

      await t.test(`${state}: nothing due: nothing written, 1 statement instead of 4`, async () => {
        await ao.setDueCount(admin, identifier, 0);
        const original = await expiry('original');
        const app = await expiry('app');
        assert.equal(original.error, null); assert.equal(app.error, null);
        assert.deepEqual(app.result, original.result);
        assert.deepEqual(original.result, {processed: 0, notificationsCreated: 0, skipped: false});
        assert.deepEqual(original.snapshot, empty, 'the original commits an empty transaction');
        assert.equal(app.snapshot, null, 'round 10 opens no transaction');
        assert.deepEqual([original.statements, app.statements], [4, 1]);
        assert.deepEqual([original.connections, app.connections], [1, 1]);
      });

      await t.test(`${state}: requests due: the same rows expired, one statement more`, async () => {
        for (const n of [1, 3, 10]) {
          const due = await ao.setDueCount(admin, identifier, n);
          const eventsBefore = (await admin.query(`SELECT count(*)::int AS n FROM ${s}.calendar_events WHERE borrow_request_id = ANY($1::bigint[])`, [due])).rows[0].n;
          const original = await expiry('original');
          const app = await expiry('app');
          assert.equal(app.error, original.error, `n=${n}: error`);
          assert.equal(original.error, null, `n=${n}: ${original.error}`);
          assert.deepEqual(app.result, original.result, `n=${n}: result`);
          assert.equal(original.result.processed, n);
          assert.deepEqual(app.snapshot, original.snapshot, `n=${n}: rows written`);
          assert.deepEqual(original.snapshot.requests.map(r => Number(r.id)), [...due].sort((a, b) => a - b), `n=${n}: the due requests`);
          assert.ok(original.snapshot.requests.every(r => r.status === 'Expired'));
          assert.equal(original.snapshot.audit.length, n);
          assert.ok(original.snapshot.inventory.length > 0, `n=${n}: reservations given back`);
          assert.equal(original.snapshot.notifications.length, n, `n=${n}: one notice per expired request`);
          assert.equal(original.snapshot.events, 0, `n=${n}: the expired requests' calendar events deleted`);
          if (n === 10) assert.ok(eventsBefore > 0, 'fixture: due requests with calendar events');
          assert.equal(app.statements, original.statements + 1, `n=${n}: statements`);
          assert.deepEqual([original.connections, app.connections], [1, 2]);
        }
        // One due request of each active status, alone: each one is found.
        for (const status of ['Pending', 'Validated', 'Approved']) {
          const due = await ao.setDueCount(admin, identifier, 1, {status});
          const original = await expiry('original');
          const app = await expiry('app');
          assert.deepEqual(original.snapshot.requests.map(r => Number(r.id)), due, `${status}: the due request`);
          assert.deepEqual(app.snapshot, original.snapshot, `${status}: rows written`);
          assert.equal(app.statements, original.statements + 1, `${status}: statements`);
        }
      });

      await t.test(`${state}: another session holds the expiry lock`, async () => {
        const holder = await pool.connect();
        try {
          await holder.query('BEGIN');
          await holder.query(EXPIRY_LOCK);
          await ao.setDueCount(admin, identifier, 0);
          let original = await expiry('original');
          let app = await expiry('app');
          // Nothing due: both write nothing; only the flag the lazy callers never read differs.
          assert.deepEqual(original.result, {processed: 0, notificationsCreated: 0, skipped: true});
          assert.deepEqual(app.result, {processed: 0, notificationsCreated: 0, skipped: false});
          assert.equal(original.snapshot, null); assert.equal(app.snapshot, null);
          assert.deepEqual([original.statements, app.statements], [3, 1]);
          await ao.setDueCount(admin, identifier, 2);
          original = await expiry('original');
          app = await expiry('app');
          assert.deepEqual(app.result, original.result);
          assert.deepEqual(original.result, {processed: 0, notificationsCreated: 0, skipped: true});
          assert.equal(original.snapshot, null); assert.equal(app.snapshot, null);
          assert.deepEqual([original.statements, app.statements], [3, 4]);
        } finally { await holder.query('ROLLBACK').catch(() => {}); holder.release(); }
      });
      await ao.setDueCount(admin, identifier, null);

      await t.test(`${state}: each action's notices: the same rows in 1 statement`, async () => {
        const recipients = {submission: 1 + counts.admins, authorization: counts.admins + 1 + 1, verification: 1 + counts.admins,
          cancellation: 1 + 1 + counts.admins};
        for (const [name, list] of Object.entries(sets)) {
          const {original} = await sameNotices(name, list, [list.length, 1]);
          assert.equal(original.written.rows.length, recipients[name], `${name}: fixture recipients`);
        }
        // Several roles, and a role with an inactive member.
        const {original} = await sameNotices('roles with inactive members', [
          {to: {roles: ['professor', 'admin']}, entry: {type: 't1', title: 'One', message: 'm1'}},
          {to: {roles: ['professor']}, entry: {type: 't2', title: 'Two', message: 'm2', relatedPath: '/p', entityType: 'e', entityId: 7}},
          {to: {user: studentId}, entry: {type: 't3', title: 'Three', message: 'm3', entityId: 0}},
        ], [3, 1]);
        const inactive = (await admin.query(`SELECT user_id FROM ${s}.profiles WHERE NOT is_active`)).rows.map(r => r.user_id);
        assert.ok(original.written.rows.every(r => !inactive.includes(r.recipient_user_id)), 'no inactive recipient');
        assert.ok(original.written.rows.some(r => r.entity_id === '0'), 'entity id 0 kept as "0"');
      });

      await t.test(`${state}: skipped notices, one notice, none`, async () => {
        const entry = {type: 'x', title: 'X', message: 'x'};
        // Missing targets are skipped by both; the two that remain go in one statement.
        await sameNotices('missing targets', [
          {to: {user: null}, entry}, {to: {roles: []}, entry}, {to: {departmentId: null, role: 'staff'}, entry},
          {to: {departmentId, role: null}, entry}, {to: {user: studentId}, entry}, {to: {roles: ['admin']}, entry},
        ], [2, 1]);
        // A department whose staff are all inactive, and one with no staff at all: no rows.
        const noStaff = '999999';
        await sameNotices('department without active staff', [
          {to: {departmentId: noStaff, role: 'staff'}, entry}, {to: {user: studentId}, entry},
          {to: {departmentId: idleDepartment, role: 'staff'}, entry},
        ], null);
        await sameNotices('department staff made inactive', sets.authorization, [3, 1],
          `UPDATE ${s}.profiles SET is_active = false WHERE role = 'staff' AND department_id = ${Number(departmentId)}`);
        // One notice left: the original statement, unchanged.
        const single = await sameNotices('one notice', [{to: {user: null}, entry}, {to: {departmentId, role: 'staff'}, entry}], [1, 1]);
        assert.deepEqual(single.app.sent, single.original.sent, 'one notice: the same statement');
        const none = await sameNotices('no notice', [{to: {user: null}, entry}, {to: {roles: []}, entry}], [0, 0]);
        assert.equal(none.original.written.rows.length, 0);
        await sameNotices('empty list', [], [0, 0]);
      });

      await t.test(`${state}: invalid notices fail in both`, async () => {
        const entry = {type: 'x', title: 'X', message: 'x'};
        // A notice without a title: the same TypeError (the original had written the notices before
        // it; the handler's transaction rolls them back), and round 10 sends nothing.
        const invalid = await sameNotices('missing title', [{to: {user: studentId}, entry}, {to: {roles: ['admin']}, entry: {type: 'x', message: 'x'}}], null);
        assert.ok(invalid.original.error instanceof TypeError);
        assert.equal(invalid.app.sent.length, 0);
        // A skipped notice is not validated, in either version.
        await sameNotices('skipped invalid notice', [{to: {user: null}, entry: {}}, {to: {user: studentId}, entry}, {to: {roles: ['admin']}, entry}], [2, 1]);
        // A malformed user id fails in the database in both.
        const bad = await sameNotices('malformed user id', [{to: {user: 'not-a-uuid'}, entry}, {to: {roles: ['admin']}, entry}], null);
        assert.match(bad.original.error.message, /uuid/);
      });
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await admin.end().catch(() => {});
  }
});
