"use strict";
// Round 5 (2026-12-22): migration 053's policies must let every kind of user see exactly the rows
// the live policies let them see, and the windowed calendar read must return exactly the
// original read's events from the window's first day. Runs on the benchmark schema as a
// non-superuser role (superusers bypass row-level security). Run: npm run test:sql:rls
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const {experiments, bodyOf, rowCount} = require('../benchmarks/appQueries');

const uuidOf = (text) => { const h = crypto.createHash('md5').update(text).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`; };
// Synthetic profiles: student k inactive when k%25=24, professor 39 and staff 7 inactive.
const people = {
  student: uuidOf('student-7'), inactiveStudent: uuidOf('student-24'), studentWithoutRequests: null,
  professor: uuidOf('professor-3'), inactiveProfessor: uuidOf('professor-39'),
  staff: uuidOf('staff-2'), inactiveStaff: uuidOf('staff-7'), admin: uuidOf('admin-0'),
  noProfile: uuidOf('nobody'), anonymous: undefined,
};
const tables = {calendar_events: 'id', inventory: 'id', laboratory_rooms: 'id', profiles: 'user_id'};
const shift = (date, days) => { const t = new Date(date + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10); };

test('migration 053 policies show every user exactly what the live policies show', {
  skip: !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false,
}, async () => {
  const client = new Client(databaseConfig());
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  await client.connect();
  const as = async (user, fn) => {
    await client.query(`SET ROLE ${support.rlsRole}`);
    await client.query("SELECT set_config('request.jwt.claims', $1, false)", [user === undefined ? '' : JSON.stringify({sub: user, role: 'authenticated'})]);
    try { return await fn(); } finally { await client.query('RESET ROLE'); await client.query("SELECT set_config('request.jwt.claims', '', false)"); }
  };
  try {
    await support.createSchema(client, identifier);
    const dataset = await support.loadAppDataset(client, identifier, 3000);
    await support.applyIndexState(client, schema, identifier, 'current');
    await client.query(`SET search_path TO ${identifier}`);
    // Every generated student has requests; add one who has none (a newly registered student).
    people.studentWithoutRequests = uuidOf('student-new');
    await client.query(`INSERT INTO profiles VALUES ($1, 'Student new', 'student', 3, true)`, [people.studentWithoutRequests]);
    const own = (await client.query('SELECT count(*)::int AS n FROM calendar_events e JOIN borrow_requests r ON r.id=e.borrow_request_id WHERE r.user_id=$1', [people.student])).rows[0].n;
    assert.ok(own > 0, 'fixture student has no borrowing events');
    // Windows for the calendar read: the benchmark's, plus the far past, the future and days with events.
    const days = (await client.query(`SELECT event_date::text AS d FROM calendar_events WHERE borrow_request_id IS NOT NULL
      GROUP BY 1 ORDER BY 1 DESC LIMIT 2`)).rows.map(r => r.d);
    const windows = [dataset.anchor, ...days, shift(dataset.anchor, -3000), shift(dataset.anchor, 3000), shift(dataset.anchor, -200)];
    const calendar = experiments.find(e => e.key === 'rls-calendar');
    const bind = (sql) => sql.replaceAll('public.', identifier + '.');

    const seen = {};
    for (const state of ['current', 'proposed']) {
      const policies = await support.applyPolicyState(client, schema, identifier, state);
      assert.equal(policies.length, 4);
      seen[state] = {};
      for (const [who, user] of Object.entries(people)) {
        seen[state][who] = await as(user, async () => {
          const out = {};
          for (const [table, key] of Object.entries(tables)) out[table] = (await client.query(`SELECT * FROM ${table} ORDER BY ${key}`)).rows;
          // The pages' own reads, and the windowed calendar against the original read cut to the window.
          for (const e of experiments.filter(x => x.rls && !x.windowed)) {
            for (const scenario of e.scenarios) out[`${e.key}/${scenario.name}`] = bodyOf(e, (await client.query(bind(e.queries.baseline), scenario.params)).rows);
          }
          for (const from of windows) {
            const windowed = (await client.query(bind(calendar.queries.optimized), [from])).rows;
            const expected = (await client.query(bind(calendar.reference), [from])).rows;
            assert.deepEqual(bodyOf(calendar, windowed), bodyOf(calendar, expected), `${state} ${who} from ${from}`);
            out[`calendar from ${from}`] = rowCount(calendar, windowed);
          }
          return out;
        });
      }
    }
    for (const who of Object.keys(people)) assert.deepEqual(seen.proposed[who], seen.current[who], `${who} sees different rows under migration 053`);

    // The policies really filter: otherwise equal results would prove nothing.
    const n = (who, table) => seen.current[who][table].length;
    const total = Object.fromEntries(await Promise.all(Object.keys(tables).map(async t => [t, (await client.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));
    assert.equal(n('admin', 'calendar_events'), total.calendar_events);
    assert.equal(n('professor', 'calendar_events'), total.calendar_events);
    assert.ok(n('student', 'calendar_events') < total.calendar_events && n('student', 'calendar_events') > n('studentWithoutRequests', 'calendar_events'));
    assert.ok(n('staff', 'calendar_events') < total.calendar_events);
    for (const who of ['inactiveStudent', 'inactiveProfessor', 'noProfile', 'anonymous']) assert.equal(n(who, 'calendar_events'), 0, who);
    assert.ok(n('staff', 'inventory') > 0 && n('staff', 'inventory') < total.inventory);
    assert.ok(n('staff', 'laboratory_rooms') > 0 && n('staff', 'laboratory_rooms') < total.laboratory_rooms);
    // Without an active profile the role is NULL, so "<> 'staff'" is NULL and the row is hidden.
    for (const who of ['inactiveStaff', 'inactiveStudent', 'noProfile', 'anonymous']) assert.equal(n(who, 'inventory'), 0, who);
    assert.equal(n('admin', 'profiles'), total.profiles);
    assert.equal(n('student', 'profiles'), 1);
    assert.equal(n('noProfile', 'profiles'), 0);
    assert.ok(seen.current.student['calendar from ' + dataset.anchor] > 0);
  } finally {
    await client.query('RESET ROLE').catch(() => {});
    await client.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await client.end();
  }
});
