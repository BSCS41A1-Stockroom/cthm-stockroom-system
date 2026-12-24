"use strict";
// Migration 054: each role reads the right calendar events, and the server's feed (listEvents)
// returns the same ones. Runs on the benchmark schema as a non-superuser role, with the live
// borrow_requests policy in place (it also applies inside the calendar policy).
// Run: npm run test:sql:calendar
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {Client} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const {queries, ownEvents} = require('../utils/calendarEventQueries');

const migration = (file) => fs.readFileSync(path.join(__dirname, '../migrations', file), 'utf8').replace(/--.*$/gm, '')
  .split(';').map(s => s.trim()).filter(s => /^create policy calendar_read_authenticated/i.test(s))[0];
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const people = {
  student: [id(1), 'student', null, true], otherStudent: [id(2), 'student', null, true], inactiveStudent: [id(3), 'student', null, false],
  professor: [id(4), 'professor', 3, true], admin: [id(5), 'admin', null, true],
  staff3: [id(6), 'staff', 3, true], staff4: [id(7), 'staff', 4, true], inactiveStaff: [id(8), 'staff', 3, false],
  head3: [id(9), 'department_head', 3, true],
};
// title: [room, request]. Room 1 / request 1 are department 3, room 2 / request 2 department 4;
// request 3 has no department (older requests). Requests 1 and 3 belong to student, 2 to otherStudent.
const events = {general: [null, null], room3: [1, null], room4: [2, null], req3: [null, 1], req4: [null, 2], reqNoDept: [null, 3]};
const all = Object.keys(events).sort();
const expected = {
  student: ['general', 'req3', 'reqNoDept', 'room3', 'room4'], otherStudent: ['general', 'req4', 'room3', 'room4'],
  professor: all, admin: all, staff3: ['general', 'req3', 'room3'], staff4: ['general', 'req4', 'room4'],
  head3: ['general', 'room3', 'room4'], inactiveStudent: [], inactiveStaff: [],
};

test('migration 054 and the server feed give each role the right calendar events', {
  skip: !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false,
}, async () => {
  const client = new Client(databaseConfig());
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  const bind = (sql) => sql.replaceAll('public.', identifier + '.').replace(/\bauth\.uid\(\)/g, `${identifier}.auth_uid()`)
    .replace(/\bto authenticated\b/i, `to ${support.rlsRole}`);
  await client.connect();
  try {
    await support.createSchema(client, identifier);
    await client.query(`SET search_path TO ${identifier}`);
    for (const [name, [user, role, department, active]] of Object.entries(people))
      await client.query('INSERT INTO profiles VALUES ($1,$2,$3,$4,$5)', [user, name, role, department, active]);
    await client.query("INSERT INTO laboratory_rooms VALUES (1,'Lab 3',3,true),(2,'Lab 4',4,true)");
    for (const [request, user, department] of [[1, id(1), 3], [2, id(2), 4], [3, id(1), null]])
      await client.query(`INSERT INTO borrow_requests (id,user_id,status,borrow_date,return_date,created_at,department_id)
        VALUES ($1,$2,'Borrowed','2026-12-01','2026-12-02',now(),$3)`, [request, user, department]);
    for (const [title, [room, request]] of Object.entries(events))
      await client.query(`INSERT INTO calendar_events (title,event_date,event_type,room_id,borrow_request_id,created_at,updated_at)
        VALUES ($1,'2026-12-01','activity',$2,$3,now(),now())`, [title, room, request]);
    await support.applyPolicyState(client, schema, identifier, 'current');
    // The live borrow_requests SELECT policy (pg_policies, read 2026-12-24).
    await client.query(`ALTER TABLE borrow_requests ENABLE ROW LEVEL SECURITY`);
    await client.query(bind(`create policy borrow_requests_role_read on public.borrow_requests for select to authenticated using (
      user_id = auth.uid() or public.current_user_role() = 'admin'
      or (public.current_user_role() = 'professor' and assigned_professor_user_id = auth.uid())
      or (public.current_user_role() in ('staff','department_head') and department_id = public.current_user_department_id()))`));

    const visible = async (user) => {
      await client.query(`SET ROLE ${support.rlsRole}`);
      await client.query("SELECT set_config('request.jwt.claims', $1, false)", [user ? JSON.stringify({sub: user}) : '']);
      try { return (await client.query('SELECT title FROM calendar_events ORDER BY title')).rows.map(r => r.title); }
      finally { await client.query('RESET ROLE'); await client.query("SELECT set_config('request.jwt.claims', '', false)"); }
    };
    const use = async (sql) => { await client.query('DROP POLICY IF EXISTS calendar_read_authenticated ON calendar_events'); if (sql) await client.query(bind(sql)); };

    // The two problems this migration is for.
    assert.deepEqual(await visible(people.staff3[0]), ['general', 'room3', 'room4'], 'live rule: staff miss their department borrowings');
    await use(migration('030_department_scope_hardening.sql'));
    assert.ok((await visible(people.student[0])).length > 0);
    const under030 = await visible(people.otherStudent[0]);
    assert.ok(under030.includes('req3'), '030: a student reads another student\'s borrowing');

    await use(migration('054_calendar_read_by_role.sql'));
    for (const [name, [user]] of Object.entries(people)) assert.deepEqual(await visible(user), expected[name], `policy: ${name}`);
    assert.deepEqual(await visible(null), [], 'policy: signed out');
    assert.deepEqual(await visible(id(99)), [], 'policy: no profile');

    // The server's feed. Inactive accounts never reach it (middleware/auth.js).
    for (const [name, [user, role, department, active]] of Object.entries(people)) {
      if (!active) continue;
      const rows = ['professor', 'staff', 'admin'].includes(role)
        ? (await client.query(bind(queries.optimized), [role === 'staff', department, null, null])).rows
        : (await client.query(bind(ownEvents), [user, null, null])).rows;
      assert.deepEqual(rows.map(r => r.title).sort(), expected[name], `server: ${name}`);
    }
    const windowed = async (from, to) => (await client.query(bind(ownEvents), [people.student[0], from, to])).rowCount;
    assert.deepEqual([await windowed('2026-12-01', '2026-12-01'), await windowed('2026-12-02', null), await windowed(null, '2026-11-30')], [5, 0, 0]);
  } finally {
    await client.query('RESET ROLE').catch(() => {});
    await client.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`);
    await client.end();
  }
});
