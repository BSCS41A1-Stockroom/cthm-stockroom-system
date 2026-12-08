"use strict";
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { queries } = require('../utils/commitmentQueries');
const { databaseConfig, openSandbox, closeSandbox, equivalent, random, summarize } = require('./commitmentSupport');

function integer(value, fallback, min, max) {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error('Invalid benchmark numeric configuration');
  return n;
}
async function main() {
  // Validate before touching the database or producing a measurement file.
  databaseConfig();
  const sizes = (process.env.SQL_BENCHMARK_SIZES || '1000,10000,100000').split(',')
    .map(n => integer(n, 1000, 1, 1000000));
  const repetitions = integer(process.env.SQL_BENCHMARK_REPETITIONS, 30, 2, 1000);
  const warmups = integer(process.env.SQL_BENCHMARK_WARMUPS, 5, 0, 100);
  const seed = integer(process.env.SQL_BENCHMARK_SEED, 42, 0, 2147483647);
  const rng = random(seed);
  const directory = path.resolve(__dirname, '../../research/sql-results');
  fs.mkdirSync(directory, {recursive:true});
  const file = path.join(directory, `commitments-${new Date().toISOString().replace(/[:.]/g,'-')}-${crypto.randomBytes(3).toString('hex')}.json`);
  const report = { status:'running', startedAt:new Date().toISOString(), sizes, repetitions, warmups, seed,
    cachePolicy:'warm/session-local synthetic tables; no cold-cache claim',
    measurement:'client-observed query latency; includes driver, transport and result decoding; not full validation or selector time',
    limits:'Narrow query benchmark, not production-schema/concurrency certification or adaptive selection evidence.',
    runtime:{node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model,cpuCount:os.cpus().length,hostMemoryBytes:os.totalmem()},
    queries:Object.fromEntries(Object.entries(queries).map(([name,sql])=>[name,{sql,sha256:crypto.createHash('sha256').update(sql).digest('hex')}])),
    workloads:[] };
  const save = () => fs.writeFileSync(file, JSON.stringify(report,null,2)+'\n');
  save();
  let client;
  try {
    client = await openSandbox();
    report.database = (await client.query(`SELECT version() AS version,
      current_setting('work_mem') AS work_mem,
      current_setting('shared_buffers') AS shared_buffers,
      current_setting('temp_buffers') AS temp_buffers,
      current_setting('max_parallel_workers_per_gather') AS max_parallel_workers_per_gather,
      current_setting('jit') AS jit,
      current_setting('plan_cache_mode') AS plan_cache_mode,
      current_setting('statement_timeout') AS statement_timeout,
      current_setting('TimeZone') AS timezone`)).rows[0];
    report.schema = 'See server/benchmarks/commitmentSupport.js; temporary permissive tables with four common indexes.';
    report.harnessHashes = Object.fromEntries(['commitments.js','commitmentSupport.js'].map(name =>
      [name,crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,name))).digest('hex')]));
    const statuses = ['Borrowed','Approved','Pending','Validated','Returned'];
    for (const size of sizes) {
      for (const distribution of ['uniform','hot-item']) {
        await client.query('TRUNCATE pg_temp.borrowing_return_items, pg_temp.borrow_request_items, pg_temp.borrow_requests');
        await client.query(`INSERT INTO pg_temp.borrow_requests
          SELECT g, ($2::text[])[1 + (((g::bigint * 1103515245 + $3::integer) % 2147483647) % 5)::integer],
            date '2026-10-01' + (((g::bigint * 48271 + $3::integer) % 2147483647) % 30)::integer,
            date '2026-10-01' + (((g::bigint * 48271 + $3::integer) % 2147483647) % 30)::integer,
            CASE WHEN g % 2=0 THEN time '09:00' ELSE NULL END,
            CASE WHEN g % 2=0 THEN time '11:00' ELSE NULL END
          FROM generate_series(1,$1::integer) g`, [size,statuses,seed]);
        await client.query(`INSERT INTO pg_temp.borrow_request_items
          SELECT g, CASE WHEN $2::boolean AND g % 10 < 8 THEN 1 ELSE 1 + ((g * 37 + $3::integer) % 100) END, 10
          FROM generate_series(1,$1::integer) g`, [size,distribution==='hot-item',seed]);
        await client.query(`INSERT INTO pg_temp.borrowing_return_items
          SELECT request_id,inventory_id,2,0,0 FROM pg_temp.borrow_request_items
          UNION ALL SELECT request_id,inventory_id,0,1,0 FROM pg_temp.borrow_request_items WHERE request_id % 2=0`);
        await client.query('ANALYZE pg_temp.borrow_requests; ANALYZE pg_temp.borrow_request_items; ANALYZE pg_temp.borrowing_return_items');
        const counts = (await client.query(`SELECT
          (SELECT count(*) FROM pg_temp.borrow_requests) AS requests,
          (SELECT count(*) FROM pg_temp.borrow_request_items) AS items,
          (SELECT count(*) FROM pg_temp.borrowing_return_items) AS returns`)).rows[0];
        const storage = (await client.query(`SELECT relname,
          pg_table_size(oid)::text AS table_bytes, pg_indexes_size(oid)::text AS index_bytes
          FROM pg_class WHERE relnamespace=pg_my_temp_schema() AND relkind='r' ORDER BY relname`)).rows;
        const cases = [
          {name:'no-match',ids:['9999'],end:'2026-10-20',start:'2026-10-20',times:['09:00','11:00']},
          {name:'one-item-narrow',ids:['1'],end:'2026-10-20',start:'2026-10-20',times:['09:00','11:00']},
          {name:'ten-items-narrow',ids:Array.from({length:10},(_,i)=>String(i+1)),end:'2026-10-20',start:'2026-10-20',times:['09:00','11:00']},
          {name:'ten-items-wide',ids:Array.from({length:10},(_,i)=>String(i+1)),end:'2026-10-31',start:'2026-10-01',times:[null,null]},
        ];
        for (const scenario of cases) {
          const params = [scenario.ids,['Pending','Validated','Approved'],scenario.end,scenario.start,...scenario.times];
          const rows = await equivalent(client, params);
          const entry = {size,distribution,scenario:scenario.name,params,counts,storage,equivalent:true,result:rows,
            status:'running',executionOrder:[],samples:{baseline:[],candidateRestricted:[],perCandidate:[]},plans:{}};
          report.workloads.push(entry);
          for(let round=-warmups;round<repetitions;round++) {
            const order = Object.keys(queries);
            for(let i=order.length-1;i>0;i--) { const j=Math.floor(rng()*(i+1)); [order[i],order[j]]=[order[j],order[i]]; }
            if(round>=0) entry.executionOrder.push(order);
            for(const name of order) {
              const start = performance.now();
              await client.query(queries[name],params);
              if(round>=0) entry.samples[name].push(performance.now()-start);
            }
          }
          entry.summary = Object.fromEntries(Object.entries(entry.samples).map(([name,values])=>[name,summarize(values)]));
          for(const [name,sql] of Object.entries(queries)) {
            entry.plans[name] = (await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+sql,params)).rows[0]['QUERY PLAN'];
            entry.summary[name].speedupVsBaseline = entry.summary.baseline.medianMs / entry.summary[name].medianMs;
          }
          entry.status='completed';
          save();
          console.log(`Completed ${size} / ${distribution} / ${scenario.name}`);
        }
      }
    }
    report.status='completed';
  } catch (error) {
    report.status='failed';
    // Avoid recording potentially sensitive connection strings/messages.
    report.failure={type:error.name,code:error.code || 'BENCHMARK_FAILED'};
    throw error;
  } finally {
    if(client) {
      try { await closeSandbox(client); report.cleanup='rolled back and disconnected'; }
      catch { report.cleanup='cleanup error; connection closed if possible'; report.status='failed'; }
    }
    report.finishedAt=new Date().toISOString(); save();
    console.log(`Report: ${file}`);
    if(report.status !== 'completed') process.exitCode=1;
  }
}
main().catch(error => {
  console.error(`Benchmark did not complete (${error.code || error.name}). Check disposable test configuration and report; no performance claim is established.`);
  process.exitCode=1;
});
