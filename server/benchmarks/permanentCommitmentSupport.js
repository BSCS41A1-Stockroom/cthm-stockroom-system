"use strict";
const crypto = require('node:crypto');
const { Client } = require('pg');
const { databaseConfig } = require('./commitmentSupport');

const profiles = Object.freeze({
  uniformLight: Object.freeze({itemsPerRequest:3,hotPercent:0,returnPercent:25,returnBatches:1,borrowedPercent:20,maxSpanDays:2}),
  hotHeavy: Object.freeze({itemsPerRequest:3,hotPercent:80,returnPercent:75,returnBatches:3,borrowedPercent:40,maxSpanDays:7}),
});
function checkedSchema(value) {
  if (!/^lmo_sql_bench_[a-f0-9]{16}$/.test(value)) throw new TypeError('Invalid benchmark schema');
  return '"'+value+'"';
}
async function openPermanent(env = process.env) {
  const client = new Client(databaseConfig(env));
  const schema = 'lmo_sql_bench_'+crypto.randomBytes(8).toString('hex');
  const identifier = checkedSchema(schema);
  let created = false;
  try {
    await client.connect();
    // Explicit SQL ensures server-observed settings, including over a pooler.
    await client.query("SET statement_timeout='30s'; SET lock_timeout='5s'");
    await client.query('BEGIN');
    await client.query(`CREATE SCHEMA ${identifier}`);
    await client.query(`SET search_path TO ${identifier}`);
    await client.query(`CREATE TABLE borrow_requests (
      id bigint PRIMARY KEY, status text NOT NULL CHECK(status IN ('Pending','Validated','Approved','Borrowed','Returned','Rejected','Cancelled')),
      borrow_date date NOT NULL, return_date date NOT NULL CHECK(return_date >= borrow_date),
      start_time time, end_time time,
      CHECK((start_time IS NULL)=(end_time IS NULL)));
      CREATE TABLE borrow_request_items (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        request_id bigint NOT NULL REFERENCES borrow_requests(id), inventory_id bigint NOT NULL,
        quantity integer NOT NULL CHECK(quantity>0), UNIQUE(request_id,inventory_id));
      CREATE TABLE borrowing_return_items (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        request_id bigint NOT NULL REFERENCES borrow_requests(id), inventory_id bigint NOT NULL,
        good_quantity integer NOT NULL CHECK(good_quantity>=0),
        damaged_quantity integer NOT NULL CHECK(damaged_quantity>=0), missing_quantity integer NOT NULL CHECK(missing_quantity>=0),
        CHECK(good_quantity+damaged_quantity+missing_quantity>0));
      CREATE INDEX ON borrow_requests(status,borrow_date,return_date);
      CREATE INDEX ON borrow_request_items(inventory_id,request_id);
      CREATE INDEX ON borrowing_return_items(request_id,inventory_id);
      CREATE INDEX ON borrowing_return_items(inventory_id,request_id);`);
    await client.query('COMMIT'); created = true;
    return {client,schema,identifier};
  } catch (error) {
    await client.query('ROLLBACK').catch(()=>{});
    await client.end().catch(()=>{});
    // The schema DDL is atomic; failure before commit does not leave half a schema.
    if (created) error.benchmarkSchema=schema;
    throw error;
  }
}
async function loadDataset(sandbox, size, seed, profileName) {
  const {client,identifier}=sandbox;
  const profile=profiles[profileName];
  if(!profile || !Number.isInteger(size) || size<1 || size>1000000 || !Number.isInteger(seed) || seed<0 || seed>2147483647) throw new TypeError('Invalid dataset');
  const start=performance.now();
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL search_path TO ${identifier}`);
    // Every target is fully scoped to the random schema created by this run.
    await client.query(`TRUNCATE ${identifier}.borrowing_return_items, ${identifier}.borrow_request_items, ${identifier}.borrow_requests RESTART IDENTITY`);
    await client.query(`INSERT INTO borrow_requests
      SELECT g, CASE WHEN h % 100 < $3::int THEN 'Borrowed'
        ELSE (ARRAY['Approved','Pending','Validated','Returned','Cancelled'])[(h % 5)::int+1] END,
        date '2026-10-01' + (d % 30)::int,
        date '2026-10-01' + (d % 30)::int + (h % ($4::int+1))::int,
        CASE WHEN h % 2=0 THEN time '09:00' ELSE NULL END,
        CASE WHEN h % 2=0 THEN time '11:00' ELSE NULL END
      FROM (SELECT g, ('x'||substr(md5(g::text||':'||$2::text||':status'),1,8))::bit(32)::bigint h,
        ('x'||substr(md5(g::text||':'||$2::text||':date'),1,8))::bit(32)::bigint d
        FROM generate_series(1,$1::int) g) source`,[size,seed,profile.borrowedPercent,profile.maxSpanDays]);
    await client.query(`INSERT INTO borrow_request_items(request_id,inventory_id,quantity)
      SELECT id, CASE WHEN hot % 100 < $3::int AND slot=0 THEN 1
        WHEN hot % 100 < $3::int THEN 2+((h+slot*29)%99)
        ELSE 1+((h+slot*29)%100) END, 10
      FROM (SELECT id, ('x'||substr(md5(id::text||':'||$1::text||':item'),1,8))::bit(32)::bigint h,
        ('x'||substr(md5(id::text||':'||$1::text||':hot'),1,8))::bit(32)::bigint hot
        FROM borrow_requests) source CROSS JOIN generate_series(0,$2::int-1) slot`,[seed,profile.itemsPerRequest,profile.hotPercent]);
    // $1 is used as the seed here; all batches sum to at most 9 of 10 units.
    await client.query(`INSERT INTO borrowing_return_items(request_id,inventory_id,good_quantity,damaged_quantity,missing_quantity)
      SELECT request_id,inventory_id,CASE WHEN batch % 3=1 THEN 3 ELSE 1 END,
        CASE WHEN batch % 3=2 THEN 1 ELSE 0 END, CASE WHEN batch % 3=0 THEN 1 ELSE 0 END
      FROM borrow_request_items CROSS JOIN generate_series(1,$3::int) batch
      WHERE (('x'||substr(md5(request_id::text||':'||inventory_id::text||':'||$1::text||':return'),1,8))::bit(32)::bigint % 100) < $2::int`,[seed,profile.returnPercent,profile.returnBatches]);
    await client.query('COMMIT');
  } catch(error) { await client.query('ROLLBACK');throw error; }
  const loadMs=performance.now()-start;
  await client.query(`ANALYZE ${identifier}.borrow_requests; ANALYZE ${identifier}.borrow_request_items; ANALYZE ${identifier}.borrowing_return_items`);
  // VACUUM separately, outside a transaction, for comparable visibility maps.
  for(const name of ['borrow_requests','borrow_request_items','borrowing_return_items']) await client.query(`VACUUM (ANALYZE) ${identifier}.${name}`);
  const counts=(await client.query(`SELECT
    (SELECT count(*) FROM ${identifier}.borrow_requests) AS requests,
    (SELECT count(*) FROM ${identifier}.borrow_request_items) AS items,
    (SELECT count(*) FROM ${identifier}.borrowing_return_items) AS returns,
    (SELECT count(*) FROM ${identifier}.borrow_requests WHERE status='Borrowed') AS borrowed_requests,
    (SELECT count(*) FROM ${identifier}.borrow_request_items WHERE inventory_id=1) AS item_one_rows`)).rows[0];
  const storage=(await client.query(`SELECT relname,relpersistence,
    pg_table_size(oid)::text AS table_bytes,pg_indexes_size(oid)::text AS index_bytes
    FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r' ORDER BY relname`,[sandbox.schema])).rows;
  return {profile:profileName,config:profile,counts,storage,loadMs};
}
async function removeTestSchema(sandbox) {
  const id=checkedSchema(sandbox.schema);
  await sandbox.client.query('ROLLBACK');
  await sandbox.client.query('SET search_path TO pg_catalog');
  // Only for explicitly disposable integration/smoke runs, never arbitrary names.
  await sandbox.client.query(`DROP SCHEMA ${id} CASCADE`);
}
module.exports={profiles,checkedSchema,openPermanent,loadDataset,removeTestSchema};
