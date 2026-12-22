"use strict";
// Original vs optimized SQL for the 2026-12-22 experiments, on the benchmark schema and
// data generator, under both index states. Run: npm run test:sql:app
require('dotenv').config({quiet: true});
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {Client} = require('pg');
const {databaseConfig} = require('../benchmarks/commitmentSupport');
const support = require('../benchmarks/appQuerySupport');
const {experiments, users} = require('../benchmarks/appQueries');

// Edge cases beyond the benchmark scenarios: empty pages, pages past the end, LIKE
// wildcards in the search text, filters that match nothing, every role combination.
const extra = {
  'borrow-list': [[false, users.admin1, false, true, 99], [true, users.nobody, false, false, null], [false, users.staff, false, true, 5]],
  'notifications': [[users.admin1]],
  'audit-log': [['', '', '', 25, 25], ['user_role_changed', '', '', 25, 100000], ['', 'inventory', '', 25, 0],
    ['', '', '_', 25, 0], ['', '', '%', 25, 0], ['', '', 'no such text', 25, 0], ['inventory_updated', 'borrowing_request', 'Staff 1', 25, 0]],
  'deadline-reminders': [],
};

test('optimized queries return exactly what the originals return, with and without migration 050', {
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
    let compared = 0, nonEmpty = 0;
    for (const state of ['current', 'proposed']) {
      await support.applyIndexState(client, schema, identifier, state);
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL search_path TO ${identifier}`);
        for (const experiment of experiments) {
          for (const params of [...experiment.scenarios.map(s => s.params), ...extra[experiment.key]]) {
            const run = (v) => client.query(experiment.queries[v].replaceAll('public.', identifier + '.'), params);
            const original = (await run('baseline')).rows;
            // Every optimized form must match for every parameter set, not only the one the app picks.
            for (const v of Object.keys(experiment.queries).filter(k => k !== 'baseline')) {
              assert.deepEqual((await run(v)).rows, original, `${state} ${experiment.key}/${v} ${JSON.stringify(params)}`);
              compared++;
            }
            if (original.length) nonEmpty++;
          }
        }
        // The tie-break must pick the later-inserted signature, as the original does.
        const tie = (await client.query(experiments[0].queries.optimized.replaceAll('public.', identifier + '.'), [false, users.admin0, false, false, null])).rows
          .filter(r => r.returned_name?.startsWith('Staff tie'));
        assert.ok(tie.length > 0, 'tie-broken return signature not seen');
        const empty = (await client.query(experiments[0].queries.optimized.replaceAll('public.', identifier + '.'), [false, users.admin0, false, false, null])).rows
          .filter(r => r.items.length === 0);
        assert.ok(empty.length > 0, 'request without items not returned');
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
