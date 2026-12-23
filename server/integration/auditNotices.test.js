"use strict";
// Round 13 (2026-12-23): an action's audit entry and notices in one statement (auditWithNotices,
// utils/actionRecord.js) write what the original two statements wrote (writeAuditLog, then the
// notices: benchmarks/auditNoticesBaseline.js), on the benchmark schema with the live definitions
// of notifications and audit_logs (submissionTailSupport.js), under the live indexes and with
// migrations 050-052:
//   - for every changed handler's audit entry and notices (auditNoticesSupport.js: one to four
//     notices to a user, the admins, a department's staff; none when a QR is printed), the same
//     audit row and notices (ids included, in the same order, the same recipients);
//   - notices whose target is missing are skipped as before;
//   - 1 statement (the original: 2, or 1 when no notice is left, and then the same statement), for
//     one notice to one user, as for several (two forms of the statement, utils/actionRecord.js);
//   - the same error (message, code, constraint, detail) for an incomplete notice, a notice a check
//     refuses and an unknown recipient or actor (the row's time in an error's detail compared as a
//     marker); the handler then rolls back, so nothing is kept either way.
// Run: npm run test:sql:auditnotices
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client, Pool} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const ao = require('../benchmarks/actionOverheadSupport');
const st = require('../benchmarks/submissionTailSupport');
const an = require('../benchmarks/auditNoticesSupport');
const baseline = require('../benchmarks/auditNoticesBaseline');
const {auditWithNotices} = require('../utils/actionRecord');

const skip = !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false;

test('round 13 audit entries and notices in one statement write what the two statements wrote', {skip}, async (t) => {
  const config = databaseConfig();
  const admin = new Client(config);
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  await admin.connect();
  let pool;
  try {
    await support.createSchema(admin, identifier);
    await support.loadAppDataset(admin, identifier, 3000);
    await st.prepareSubmissionTables(admin, identifier);
    pool = new Pool({...config, max: 2});
    const base = await st.sequenceBase(admin, identifier);

    // One action's audit entry and notices in a transaction that is rolled back, counted.
    async function run(variant, shape) {
      await st.resetSequences(admin, identifier, base);
      const client = await ao.benchClient(pool, identifier);
      const out = {error: null, written: null, statements: 0};
      try {
        await client.raw.query('BEGIN');
        const start = client.run.statements;
        try {
          await (variant === 'original' ? baseline.originalAuditThenNotices : auditWithNotices)(client, shape.actor, shape.entry, shape.notices);
        } catch (e) {
          out.error = {name: e.name, message: e.message, code: e.code ?? null, constraint: e.constraint ?? null, detail: e.detail?.replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?\+00/g, 'NOW') ?? null};
        }
        out.statements = client.run.statements - start;
        if (!out.error) out.written = await an.written(client.raw, identifier, base);
      } finally {
        await client.raw.query('ROLLBACK');
        await client.release();
      }
      return out;
    }
    async function same(shape) {
      const original = await run('original', shape);
      const app = await run('app', shape);
      assert.deepEqual(app.error, original.error, `${shape.name}: error`);
      assert.deepEqual(app.written, original.written, `${shape.name}: rows written`);
      return {original, app};
    }
    const {student, admin: headAdmin} = an.people;
    const activeAdmins = Number((await admin.query(`SELECT count(*) FROM ${identifier}.profiles WHERE role = 'admin' AND is_active`)).rows[0].count);
    const departmentStaff = Number((await admin.query(`SELECT count(*) FROM ${identifier}.profiles WHERE role = 'staff' AND is_active AND department_id = $1`, [an.DEPARTMENT])).rows[0].count);
    assert.ok(activeAdmins >= 2 && departmentStaff >= 1, 'fixture: admins and department staff to notify');

    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(admin, schema, identifier, state);
      await admin.query('RESET search_path');
      await st.submissionIndexes(admin, identifier);

      await t.test(`${state}: every changed handler's audit entry and notices`, async () => {
        for (const shape of an.actionShapes()) {
          const {original, app} = await same(shape);
          const w = original.written;
          assert.equal(w.audit.length, 1, `${shape.name}: one audit row`);
          assert.equal(w.audit[0].action, shape.entry.action);
          assert.equal(w.audit[0].created_now, true);
          const expected = shape.notices.reduce((n, {to}) => n + ('user' in to ? 1 : 'roles' in to ? activeAdmins : departmentStaff), 0);
          assert.equal(w.notifications.length, expected, `${shape.name}: notices`);
          assert.deepEqual(w.notifications.map(n => n.type), shape.notices.flatMap(({to, entry}) =>
            Array('user' in to ? 1 : 'roles' in to ? activeAdmins : departmentStaff).fill(entry.type)), `${shape.name}: notice order`);
          assert.equal(original.statements, shape.notices.length ? 2 : 1, `${shape.name}: original statements`);
          assert.equal(app.statements, 1, `${shape.name}: round 13 statements`);
        }
      });

      await t.test(`${state}: missing targets are skipped; none left sends the audit entry alone`, async () => {
        const [verify] = an.actionShapes();
        const notice = verify.notices[0].entry;
        const mixed = {...verify, name: 'missing targets', notices: [{to: {user: null}, entry: notice}, {to: {roles: []}, entry: notice},
          {to: {departmentId: null, role: 'staff'}, entry: notice}, {to: {user: student.id}, entry: notice}]};
        const a = await same(mixed);
        assert.equal(a.original.written.notifications.length, 1);
        assert.deepEqual([a.original.statements, a.app.statements], [2, 1]);
        const none = {...verify, name: 'no target left', notices: mixed.notices.slice(0, 3)};
        const b = await same(none);
        assert.equal(b.original.written.notifications.length, 0);
        assert.equal(b.original.written.audit.length, 1);
        assert.deepEqual([b.original.statements, b.app.statements], [1, 1]);
      });

      await t.test(`${state}: the same error`, async () => {
        const [verify] = an.actionShapes();
        const notice = verify.notices[0];
        const incomplete = await same({...verify, name: 'incomplete notice', notices: [notice, {to: {roles: ['admin']}, entry: {type: 'x'}}]});
        assert.match(incomplete.original.error.message, /title, and message are required/);
        assert.equal(incomplete.app.statements, 0, 'checked before anything is sent');
        const long = await same({...verify, name: 'title too long', notices: [notice, {to: {roles: ['admin']}, entry: {...notice.entry, title: 'T'.repeat(121)}}]});
        assert.equal(long.original.error.constraint, 'notifications_title_check');
        const longOne = await same({...verify, name: 'title too long, one user notice', notices: [{...notice, entry: {...notice.entry, title: 'T'.repeat(121)}}]});
        assert.equal(longOne.original.error.constraint, 'notifications_title_check');
        const unknown = await same({...verify, name: 'unknown recipient', notices: [{to: {user: '00000000-0000-4000-8000-00000000dead'}, entry: notice.entry}]});
        assert.equal(unknown.original.error.constraint, 'notifications_recipient_user_id_fkey');
        const actor = await same({...verify, name: 'unknown actor', actor: {...headAdmin, id: '00000000-0000-4000-8000-00000000beef'}});
        assert.equal(actor.original.error.constraint, 'audit_logs_actor_user_id_fkey');
      });
    }
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP SCHEMA ${identifier} CASCADE`).catch(() => {});
    await admin.end();
  }
});
