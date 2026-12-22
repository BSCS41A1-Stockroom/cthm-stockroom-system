"use strict";
// Original vs optimized SQL for the 2026-12-22 experiments (round 2, reports summary, calendar feed), on the
// benchmark schema and data generator, under both index states. Run: npm run test:sql:app
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const {experiments, users, paramsOf} = require('../benchmarks/appQueries');

// Edge cases beyond the benchmark scenarios: empty pages, pages past the end, LIKE
// wildcards in the search text, filters that match nothing, every role combination.
const extra = {
  'borrow-list': [[false, users.admin1, false, true, 99], [true, users.nobody, false, false, null], [false, users.staff, false, true, 5]],
  'notifications': [[users.admin1]],
  'audit-log': [['', '', '', 25, 25], ['user_role_changed', '', '', 25, 100000], ['', 'inventory', '', 25, 0],
    ['', '', '_', 25, 0], ['', '', '%', 25, 0], ['', '', 'no such text', 25, 0], ['inventory_updated', 'borrowing_request', 'Staff 1', 25, 0]],
  'deadline-reminders': [],
  // Reports: single days and two-day spans around receipts, return batches and maintenance
  // records stamped exactly at Manila midnight (and 1 microsecond before), a department with
  // no data, a range with no data, and ranges that start mid-month.
  'report-summary': d => d.edgeRanges,
  'report-monthly': d => d.edgeRanges,
  'report-recent': d => d.edgeRanges,
  'report-upcoming': () => [[99]],
  // Calendar feed: one-day windows on days with events (inclusive on both ends), a window that
  // ends on a day with events, an empty window, windows before and after all data, a reversed
  // department, a department with no rooms or requests, and NULL department for staff.
  'calendar-events': d => [
    ...d.eventDays.flatMap(day => [[false, 3, day, day], [true, 3, day, day], [false, null, null, day], [true, 5, shift(day, -7), day]]),
    [false, 3, shift(d.anchor, 3000), null], [false, 3, null, shift(d.anchor, -3000)], [true, 99, null, null],
    [true, null, null, null], [false, 3, shift(d.anchor, -30), shift(d.anchor, 30)]],
};
const shift = (date, days) => { const t = new Date(date + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + days); return t.toISOString().slice(0, 10); };
const resolve = (params, dataset) => typeof params === 'function' ? params(dataset) : params;

test('optimized queries return exactly what the originals return, with and without migrations 050-052', {
  skip: !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes' ? 'Requires disposable test database and opt-in' : false,
}, async () => {
  const client = new Client(databaseConfig());
  const schema = 'lmo_sql_bench_' + crypto.randomBytes(8).toString('hex');
  const identifier = support.checkedSchema(schema);
  await client.connect();
  try {
    await support.createSchema(client, identifier);
    const dataset = await support.loadAppDataset(client, identifier, 3000);
    // The fixture must contain the cases the rewrites have to preserve.
    const facts = (await client.query(`SELECT
      (SELECT count(*) FROM ${identifier}.borrow_requests r WHERE NOT EXISTS (SELECT 1 FROM ${identifier}.borrow_request_items i WHERE i.request_id=r.id))::int AS no_items,
      (SELECT count(*) FROM ${identifier}.borrow_request_items i WHERE NOT EXISTS (SELECT 1 FROM ${identifier}.inventory v WHERE v.id=i.inventory_id))::int AS missing_inventory,
      (SELECT count(*) FROM (SELECT request_id, signed_at FROM ${identifier}.borrowing_transaction_signatures WHERE transaction_type='return' GROUP BY 1,2 HAVING count(*)>1) t)::int AS tied_signatures,
      (SELECT count(*) FROM ${identifier}.borrow_requests WHERE status='Cancelled')::int AS cancelled`)).rows[0];
    for (const [name, value] of Object.entries(facts)) assert.ok(value > 0, `fixture lacks ${name}`);
    // Days on which a receipt, return batch or maintenance record sits exactly on Manila midnight.
    const midnight = (table, column) => `SELECT DISTINCT (${column} AT TIME ZONE 'Asia/Manila')::date::text AS day FROM ${identifier}.${table}
      WHERE ${column} = ((${column} AT TIME ZONE 'Asia/Manila')::date)::timestamp AT TIME ZONE 'Asia/Manila'`;
    const edgeDays = [];
    for (const [table, column] of [['transaction_receipts', 'created_at'], ['borrowing_return_items', 'created_at'], ['asset_maintenance_records', 'opened_at']]) {
      const days = (await client.query(midnight(table, column) + ' ORDER BY 1 DESC LIMIT 2')).rows.map(r => r.day);
      assert.ok(days.length === 2, `fixture lacks ${table} rows at Manila midnight`);
      edgeDays.push(...days);
    }
    dataset.edgeRanges = [
      ...edgeDays.flatMap(day => [[day, day, null], [shift(day, -1), shift(day, -1), null], [shift(day, -1), day, null], [day, day, 3]]),
      [dataset.anchor, dataset.anchor, null], [shift(dataset.anchor, -45), dataset.anchor, 99],
      [shift(dataset.anchor, 400), shift(dataset.anchor, 410), null], [shift(dataset.anchor, -75), shift(dataset.anchor, -20), 3]];
    // A boundary receipt must actually fall on the first or last day of a compared range.
    const boundary = (await client.query(`SELECT count(*)::int AS n FROM ${identifier}.transaction_receipts
      WHERE created_at = ($1::date)::timestamp AT TIME ZONE 'Asia/Manila'`, [edgeDays[0]])).rows[0].n;
    assert.ok(boundary > 0, 'no receipt on the range boundary');
    // Days with several kinds of calendar events, including timed and untimed events on one day.
    dataset.eventDays = (await client.query(`SELECT event_date::text AS day FROM ${identifier}.calendar_events
      GROUP BY event_date HAVING count(DISTINCT event_type) >= 3 AND bool_or(start_time IS NULL) AND bool_or(start_time IS NOT NULL)
      ORDER BY event_date DESC LIMIT 3`)).rows.map(r => r.day);
    assert.equal(dataset.eventDays.length, 3, 'fixture lacks mixed calendar days');
    let compared = 0, nonEmpty = 0;
    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(client, schema, identifier, state);
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL search_path TO ${identifier}`);
        // "Returned today": return records at today's Manila midnight, 1 microsecond before it,
        // the last microsecond of today and tomorrow's midnight (rolled back with the transaction).
        const today = `((now() AT TIME ZONE 'Asia/Manila')::date)::timestamp AT TIME ZONE 'Asia/Manila'`;
        await client.query(`INSERT INTO borrowing_return_items(return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, created_at)
          SELECT request_id * 10 + 5 + n, request_id, inventory_id, 1 + n, n, n % 2, ${today} + offs
            FROM (SELECT * FROM borrowing_return_items ORDER BY id LIMIT 6) sample
            CROSS JOIN (VALUES (0, interval '0'), (1, interval '-1 microsecond'), (2, interval '1 day' - interval '1 microsecond'), (3, interval '1 day')) v(n, offs)`);
        const todayRows = (await client.query(`SELECT count(*) FILTER (WHERE created_at >= ${today} AND created_at < ${today} + interval '1 day')::int AS n
          FROM borrowing_return_items`)).rows[0].n;
        assert.ok(todayRows >= 12, 'returned-today boundary rows missing');
        // RLS reads (round 5) only make sense as a signed-in user: integration/rlsPolicies.test.js.
        for (const experiment of experiments.filter(e => !e.rls)) {
          for (const params of [...experiment.scenarios.map(s => resolve(s.params, dataset)), ...resolve(extra[experiment.key], dataset)]) {
            const run = (v) => client.query(experiment.queries[v].replaceAll('public.', identifier + '.'), paramsOf(experiment, v, params));
            // Windowed experiments: the expected rows are the original's rows inside the window.
            const original = experiment.reference
              ? (await client.query(experiment.reference.replaceAll('public.', identifier + '.'), params)).rows
              : (await run('baseline')).rows;
            // Every optimized form must match for every parameter set, not only the one the app picks.
            for (const v of Object.keys(experiment.queries).filter(k => k !== 'baseline')) {
              assert.deepEqual((await run(v)).rows, original, `${state} ${experiment.key}/${v} ${JSON.stringify(params)}`);
              compared++;
            }
            if (original.length) nonEmpty++;
          }
        }
        // The report counted the rows stamped today, and only those (good + damaged + missing).
        const report = experiments.find(e => e.key === 'report-summary').queries;
        const returnedToday = (await client.query(report.optimized.replaceAll('public.', identifier + '.'), [dataset.anchor, dataset.anchor, null])).rows[0].returned_today;
        const expected = (await client.query(`SELECT sum(good_quantity + damaged_quantity + missing_quantity)::text AS n FROM borrowing_return_items
          WHERE created_at >= ${today} AND created_at < ${today} + interval '1 day'`)).rows[0].n;
        assert.equal(returnedToday, expected);
        // The tie-break must pick the later-inserted signature, as the original does.
        const tie = (await client.query(experiments[0].queries.optimized.replaceAll('public.', identifier + '.'), [false, users.admin0, false, false, null])).rows
          .filter(r => r.returned_name?.startsWith('Staff tie'));
        assert.ok(tie.length > 0, 'tie-broken return signature not seen');
        const empty = (await client.query(experiments[0].queries.optimized.replaceAll('public.', identifier + '.'), [false, users.admin0, false, false, null])).rows
          .filter(r => r.items.length === 0);
        assert.ok(empty.length > 0, 'request without items not returned');
        // The no-window call must still return every event, and the windowed query must drop
        // events outside the window (the original returns them).
        const feed = experiments.find(e => e.key === 'calendar-events');
        const allEvents = (await client.query('SELECT count(*)::int AS n FROM calendar_events')).rows[0].n;
        const noWindow = (await client.query(feed.queries.optimized.replaceAll('public.', identifier + '.'), [false, 3, null, null])).rows.length;
        assert.equal(noWindow, allEvents);
        const fromToday = (await client.query(feed.queries.optimized.replaceAll('public.', identifier + '.'), [false, 3, dataset.anchor, null])).rows;
        assert.ok(fromToday.length > 0 && fromToday.length < allEvents / 2, `from-today window kept ${fromToday.length} of ${allEvents}`);
      } finally { await client.query('ROLLBACK'); }
    }
    assert.ok(compared >= 40 && nonEmpty >= 20, `compared ${compared}, non-empty ${nonEmpty}`);
    assert.ok(dataset.counts.borrow_requests === 3000);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.query(`DROP SCHEMA IF EXISTS ${identifier} CASCADE`).catch(() => {});
    await client.end();
  }
});
