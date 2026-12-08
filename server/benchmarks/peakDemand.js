"use strict";
require('dotenv').config({quiet:true});
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {queries,forSchema}=require('../utils/peakDemandQueries');
const {openPermanent,loadDataset,profiles}=require('./permanentCommitmentSupport');
const {databaseConfig,random,summarize}=require('./commitmentSupport');
function integer(value,fallback,min,max){const n=value==null?fallback:Number(value);if(!Number.isSafeInteger(n)||n<min||n>max)throw new TypeError('Invalid benchmark configuration');return n;}
function shuffled(names,rng){const a=[...names];for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
async function main(){
 databaseConfig();
 const started=performance.now();
 const sizes=(process.env.SQL_BENCHMARK_SIZES||'1000,10000,100000').split(',').map(v=>integer(v,1000,1,1000000));
 const seeds=(process.env.SQL_BENCHMARK_SEEDS||'42,137').split(',').map(v=>integer(v,42,0,2147483647));
 const repetitions=integer(process.env.SQL_BENCHMARK_REPETITIONS,30,2,1000);
 const warmups=integer(process.env.SQL_BENCHMARK_WARMUPS,5,0,100);
 const planRepetitions=integer(process.env.SQL_BENCHMARK_PLAN_REPETITIONS,5,1,30);
 const directory=path.resolve(__dirname,'../../research/sql-results');fs.mkdirSync(directory,{recursive:true});
 const file=path.join(directory,`peak-demand-${new Date().toISOString().replace(/[:.]/g,'-')}-${crypto.randomBytes(3).toString('hex')}.json`);
 const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
 const source=fs.readFileSync(path.resolve(__dirname,'../utils/inventoryCommitments.js'),'utf8');
 assert.equal(source.match(/client\.query\(\s*`([\s\S]*?)`,/)[1].replaceAll('\r\n','\n'),queries.baseline);
 const report={status:'running',startedAt:new Date().toISOString(),target:'scheduled peak demand',tableMode:'permanent',sizes,seeds,repetitions,warmups,planRepetitions,
  profiles,queryParameters:[1,null],dateSpanDays:365,dateAnchor:null,orderSeed:20261107,
  timeouts:{preparation:'120s',comparison:'30s'},
  cachePolicy:'Warm; VACUUM ANALYZE after dataset preparation; no cold-cache claim',
  source:{file:'server/utils/inventoryCommitments.js',sha256:hash(source),capturedText:source},
  queries:Object.fromEntries(Object.entries(queries).map(([key,sql])=>[key,{template:sql,templateSha256:hash(sql)}])),
  harnessHashes:Object.fromEntries(['peakDemand.js','permanentCommitmentSupport.js','commitmentSupport.js'].map(name=>[name,hash(fs.readFileSync(path.join(__dirname,name)))])),
  runtime:{node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model,hostMemoryBytes:os.totalmem()},
  limits:'Application-valid finite dates; date-only peak semantics; single connection; simplified permanent-table schema; two combined profiles; no production rollout.',
  workloads:[]};
 const save=()=>fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');save();
 let sandbox,active=false;
 try{
  sandbox=await openPermanent();const {client,identifier}=sandbox;report.schema=sandbox.schema;save();
  report.dateAnchor=(await client.query("SELECT ((now() AT TIME ZONE 'Asia/Manila')::date+1)::text AS date")).rows[0].date;
  report.database=(await client.query(`SELECT version() AS version,current_setting('work_mem') AS work_mem,
    current_setting('shared_buffers') AS shared_buffers,current_setting('max_parallel_workers_per_gather') AS max_parallel_workers_per_gather,
    current_setting('jit') AS jit,current_setting('plan_cache_mode') AS plan_cache_mode,current_setting('statement_timeout') AS statement_timeout,
    current_setting('TimeZone') AS timezone`)).rows[0];
  report.indexes=(await client.query('SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY tablename,indexname',[sandbox.schema])).rows;
  report.constraints=(await client.query(`SELECT cls.relname AS table_name,con.conname,pg_get_constraintdef(con.oid) AS definition
    FROM pg_constraint con JOIN pg_class cls ON cls.oid=con.conrelid WHERE con.connamespace=$1::regnamespace ORDER BY cls.relname,con.conname`,[sandbox.schema])).rows;
  const executed={};for(const name of Object.keys(queries)){
   executed[name]=forSchema(name,sandbox.schema);report.queries[name].executedSql=executed[name];report.queries[name].executedSha256=hash(executed[name]);
  }
  const prefix=queries.baseline.slice(0,queries.baseline.indexOf('     ), candidate_dates AS ('));
  report.characterizationSql=(prefix+` ) SELECT count(*) AS commitments,
    count(*) FILTER(WHERE status<>'Borrowed') AS scheduled,
    count(DISTINCT borrow_date) FILTER(WHERE status<>'Borrowed') AS distinct_starts FROM commitments`).replaceAll('public.',identifier+'.');
  const names=Object.keys(queries),rng=random(report.orderSeed);
  for(const size of sizes)for(const seed of seeds)for(const profile of Object.keys(profiles)){
   report.currentOperation={phase:'preparation',size,seed,profile};save();
   await client.query("SET statement_timeout='120s'");
   const prepared=performance.now();
   const meta=await loadDataset(sandbox,size,seed,profile);
   // Original peak query excludes past scheduled starts. Anchor synthetic dates
   // in the future and record absolute dates; never alter the original predicate.
   await client.query(`UPDATE ${identifier}.borrow_requests SET
     borrow_date=$1::date+(('x'||substr(md5(id::text||':'||$2::text||':peak_date'),1,8))::bit(32)::bigint % 365)::int,
     return_date=$1::date+(('x'||substr(md5(id::text||':'||$2::text||':peak_date'),1,8))::bit(32)::bigint % 365)::int+(return_date-borrow_date)`,[report.dateAnchor,seed]);
   for(const table of ['borrow_requests','borrow_request_items','borrowing_return_items'])await client.query(`VACUUM (ANALYZE) ${identifier}.${table}`);
   meta.totalPreparationMs=performance.now()-prepared;
   meta.storage=(await client.query(`SELECT relname,relpersistence,pg_table_size(oid)::text AS table_bytes,pg_indexes_size(oid)::text AS index_bytes
     FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r' ORDER BY relname`,[sandbox.schema])).rows;
   await client.query("SET statement_timeout='30s'");
   await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');active=true;
   const entry={size,seed,profile,meta,status:'checking',equivalent:false,
     samples:Object.fromEntries(names.map(name=>[name,[]])),order:[],
     server:Object.fromEntries(names.map(name=>[name,{executionMs:[],planningMs:[],rootBuffers:[]}]))};
   report.workloads.push(entry);report.currentOperation={phase:'equivalence',size,seed,profile};save();
   entry.characterization=(await client.query(report.characterizationSql,report.queryParameters)).rows[0];
   const original=(await client.query(executed.baseline,report.queryParameters)).rows[0];
   for(const name of names)assert.deepEqual((await client.query(executed[name],report.queryParameters)).rows[0],original,'Peak output mismatch: '+name);
   entry.result=original;entry.equivalent=true;entry.status='timing';report.currentOperation.phase='timing';save();
   for(let round=-warmups;round<repetitions;round++){
    const order=shuffled(names,rng);if(round>=0)entry.order.push(order);
    for(const name of order){const start=performance.now();await client.query(executed[name],report.queryParameters);if(round>=0)entry.samples[name].push(performance.now()-start);}
   }
   entry.summary=Object.fromEntries(names.map(name=>[name,summarize(entry.samples[name])]));entry.plans={};
   report.currentOperation.phase='execution plans';save();
   for(let round=0;round<planRepetitions;round++)for(const name of shuffled(names,rng)){
    const plan=(await client.query('EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+executed[name],report.queryParameters)).rows[0]['QUERY PLAN'];
    entry.server[name].executionMs.push(plan[0]['Execution Time']);entry.server[name].planningMs.push(plan[0]['Planning Time']);
    entry.server[name].rootBuffers.push(Object.fromEntries(Object.entries(plan[0].Plan).filter(([key])=>/Blocks$/.test(key))));
    if(round===0)entry.plans[name]=plan;
   }
   for(const name of names){entry.server[name].executionSummary=summarize(entry.server[name].executionMs);entry.server[name].planningSummary=summarize(entry.server[name].planningMs);}
   entry.status='completed';await client.query('COMMIT');active=false;save();
   console.log(`Completed peak demand ${size} / seed ${seed} / ${profile}`);
  }
  report.status='completed';report.currentOperation.phase='completed';report.retainedDataset={size:sizes.at(-1),seed:seeds.at(-1),profile:Object.keys(profiles).at(-1)};
 }catch(error){report.status='failed';report.failure={type:error.name,code:error.code||'BENCHMARK_FAILED',
   reason:/statement timeout/i.test(error.message||'')?'statement timeout':'see error code; unclassified failure'};process.exitCode=1;}
 finally{
  if(sandbox){if(active)await sandbox.client.query('ROLLBACK').catch(()=>{});await sandbox.client.end().catch(()=>{});report.cleanup='disconnected; permanent synthetic schema retained';}
  report.finishedAt=new Date().toISOString();report.elapsedMs=performance.now()-started;save();
  console.log(`Report: ${file}`);if(report.schema)console.log('Retained synthetic schema: '+report.schema);
  if(report.status!=='completed')console.error('Benchmark incomplete: '+(report.failure?.code||'unknown'));
 }
}
main().catch(error=>{console.error('Peak benchmark could not start: '+(error.code||error.name));process.exitCode=1;});
