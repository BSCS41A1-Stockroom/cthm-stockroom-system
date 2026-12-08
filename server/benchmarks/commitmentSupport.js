"use strict";
const { Client } = require('pg');
const { queries } = require('../utils/commitmentQueries');
const assert = require('node:assert/strict');

function databaseConfig(env = process.env) {
  const connectionString = env.TEST_DATABASE_URL;
  if (!connectionString) throw new Error('Set TEST_DATABASE_URL to a disposable PostgreSQL database.');
  if (env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes') throw new Error('Set SQL_BENCHMARK_ALLOW_DISPOSABLE=yes only for a disposable test database.');
  if (env.DATABASE_URL && connectionString === env.DATABASE_URL) throw new Error('TEST_DATABASE_URL must not equal DATABASE_URL.');
  return { connectionString, connectionTimeoutMillis: 10000, statement_timeout: 30000,
    application_name: 'lmo-sql-research' };
}
async function openSandbox(env = process.env) {
  const client = new Client(databaseConfig(env));
  try {
    await client.connect();
    await client.query('BEGIN');
    // No public-schema resolution. These session-local tables shadow nothing
    // outside this transaction and are discarded on rollback/disconnection.
    await client.query('SET LOCAL search_path TO pg_temp');
    await client.query('SET LOCAL lock_timeout TO \'5s\'');
    await client.query(`CREATE TEMP TABLE borrow_requests (
      id bigint PRIMARY KEY, status text, borrow_date date, return_date date,
      start_time time, end_time time) ON COMMIT DROP;
      CREATE TEMP TABLE borrow_request_items (request_id bigint, inventory_id bigint, quantity integer) ON COMMIT DROP;
      CREATE TEMP TABLE borrowing_return_items (request_id bigint, inventory_id bigint,
        good_quantity integer, damaged_quantity integer, missing_quantity integer) ON COMMIT DROP;
      CREATE INDEX ON borrow_requests(status,borrow_date,return_date);
      CREATE INDEX ON borrow_request_items(inventory_id,request_id);
      CREATE INDEX ON borrowing_return_items(request_id,inventory_id);
      CREATE INDEX ON borrowing_return_items(inventory_id,request_id);`);
    return client;
  } catch (error) { await client.end().catch(() => {}); throw error; }
}
async function closeSandbox(client) {
  try { await client.query('ROLLBACK'); } finally { await client.end(); }
}
function canonical(rows) {
  return rows.map(row => ({inventory_id: String(row.inventory_id), quantity: String(row.quantity),
    has_invalid_quantity: row.has_invalid_quantity})).sort((a,b) => a.inventory_id.localeCompare(b.inventory_id));
}
async function equivalent(client, params) {
  const original = canonical((await client.query(queries.baseline, params)).rows);
  for (const [strategy, sql] of Object.entries(queries)) {
    assert.deepEqual(canonical((await client.query(sql, params)).rows), original, `Result mismatch: ${strategy}`);
  }
  return original;
}
function random(seed) {
  let state = seed >>> 0;
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
}
function summarize(samples) {
  if (!samples.length) throw new Error('No samples');
  const sorted = [...samples].sort((a,b) => a-b);
  const percentile = p => sorted[Math.max(0, Math.ceil(p * sorted.length)-1)];
  const mid = Math.floor(sorted.length/2);
  return { count: sorted.length, medianMs: sorted.length % 2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2,
    p95Ms: percentile(.95), iqrMs: percentile(.75)-percentile(.25), minMs: sorted[0], maxMs: sorted.at(-1) };
}
module.exports = { databaseConfig, openSandbox, closeSandbox, canonical, equivalent, random, summarize };
