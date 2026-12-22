"use strict";
require('dotenv').config({quiet:true});
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {queries}=require('../utils/commitmentQueries');
const {databaseConfig,equivalent,random,summarize}=require('./commitmentSupport');
const {openPermanent,loadDataset,profiles}=require('./permanentCommitmentSupport');

function number(value,fallback,min,max){
 const n=value==null?fallback:Number(value);
 if(!Number.isSafeInteger(n)||n<min||n>max)throw new TypeError('Invalid benchmark configuration');
 return n;
}
function permutation(names,rng){
 const values=[...names];for(let i=values.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[values[i],values[j]]=[values[j],values[i]];}return values;
}
async function main(){
 databaseConfig();
 const sizes=(process.env.SQL_BENCHMARK_SIZES||'1000,10000,100000').split(',').map(v=>number(v,1000,1,1000000));
 const seeds=(process.env.SQL_BENCHMARK_SEEDS||'42,137').split(',').map(v=>number(v,42,0,2147483647));
 const repetitions=number(process.env.SQL_BENCHMARK_REPETITIONS,30,2,1000);
 const warmups=number(process.env.SQL_BENCHMARK_WARMUPS,5,0,100);
 const planRepetitions=number(process.env.SQL_BENCHMARK_PLAN_REPETITIONS,5,1,30);
 // Optional subset, e.g. SQL_BENCHMARK_STRATEGIES=baseline,perCandidate,perCandidateIndexed.
 // The equivalence gate still checks every strategy; baseline is always timed.
 const wanted=(process.env.SQL_BENCHMARK_STRATEGIES||'').split(',').map(v=>v.trim()).filter(Boolean);
 for(const name of wanted)if(!Object.hasOwn(queries,name))throw new TypeError('Unknown strategy '+name);
 const autocommit=process.env.SQL_BENCHMARK_AUTOCOMMIT==='yes';
 const names=Object.keys(queries).filter(name=>!wanted.length||name==='baseline'||wanted.includes(name)),rng=random(20261105);
 const directory=path.resolve(__dirname,'../../research/sql-results');fs.mkdirSync(directory,{recursive:true});
 const file=path.join(directory,`permanent-${new Date().toISOString().replace(/[:.]/g,'-')}-${crypto.randomBytes(3).toString('hex')}.json`);
 const digest=buffer=>crypto.createHash('sha256').update(buffer).digest('hex');
 const report={status:'running',startedAt:new Date().toISOString(),tableMode:'permanent',sizes,seeds,profiles,
  repetitions,warmups,planRepetitions,orderSeed:20261105,
  measurement:'client-observed plain query latency; separately repeated instrumented server execution/planning time',
  cachePolicy:'warm; VACUUM ANALYZE before each dataset; no cache eviction or cold-cache claim',
  datasetNote:'Two combined workload profiles; changes between profiles are not isolated causal-factor experiments.',
  timedStrategies:names,transactionMode:autocommit?'autocommit (one statement per transaction)':'one REPEATABLE READ READ ONLY transaction per dataset',
  queries:Object.fromEntries(names.map(name=>[name,{sql:queries[name],sha256:digest(queries[name])}])),
  harnessHashes:Object.fromEntries(['permanentCommitments.js','permanentCommitmentSupport.js','commitmentSupport.js'].map(name=>[name,digest(fs.readFileSync(path.join(__dirname,name)))])),
  runtime:{node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model,hostMemoryBytes:os.totalmem()},
  datasets:[],workloads:[],limits:'Simplified query-relevant schema, warm cloud experiment, sequential single connection; no production concurrency or adaptive-selector validation.'};
 const save=()=>fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');save();
 let sandbox,transaction=false;
 try{
  sandbox=await openPermanent();report.schema=sandbox.schema;save();
  const {client,identifier}=sandbox;
  report.database=(await client.query(`SELECT version() AS version,current_setting('work_mem') AS work_mem,
    current_setting('shared_buffers') AS shared_buffers,current_setting('max_parallel_workers_per_gather') AS max_parallel_workers_per_gather,
    current_setting('jit') AS jit,current_setting('plan_cache_mode') AS plan_cache_mode,current_setting('statement_timeout') AS statement_timeout,
    current_setting('TimeZone') AS timezone,current_setting('search_path') AS search_path`)).rows[0];
  report.indexes=(await client.query('SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname=$1 ORDER BY tablename,indexname',[sandbox.schema])).rows;
  report.columns=(await client.query('SELECT table_name,column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema=$1 ORDER BY table_name,ordinal_position',[sandbox.schema])).rows;
  report.constraints=(await client.query(`SELECT cls.relname AS table_name,con.conname,pg_get_constraintdef(con.oid) AS definition
    FROM pg_constraint con JOIN pg_class cls ON cls.oid=con.conrelid WHERE con.connamespace=$1::regnamespace ORDER BY cls.relname,con.conname`,[sandbox.schema])).rows;
  const cases=[
   {name:'no-match',ids:['9999'],end:'2026-10-20',start:'2026-10-20',times:['09:00','11:00']},
   {name:'one-item-narrow',ids:['1'],end:'2026-10-20',start:'2026-10-20',times:['09:00','11:00']},
   {name:'ten-items-wide',ids:Array.from({length:10},(_,i)=>String(i+1)),end:'2026-10-31',start:'2026-10-01',times:[null,null]},
  ];
  for(const size of sizes)for(const seed of seeds)for(const profile of Object.keys(profiles)){
   const dataset={size,seed,...await loadDataset(sandbox,size,seed,profile)};
   report.datasets.push(dataset);save();
   // SQL_BENCHMARK_AUTOCOMMIT=yes (2026-12-22): time every statement in its own transaction,
   // as the app does. Inside one long transaction a statement's unnamed portal is released
   // only when the next statement starts, so part of its cost lands on the next query.
   if(autocommit)await client.query(`SET search_path TO ${identifier}`);
   else{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');transaction=true;
   await client.query(`SET LOCAL search_path TO ${identifier}`);}
   for(const scenario of cases){
    const params=[scenario.ids,['Pending','Validated','Approved'],scenario.end,scenario.start,...scenario.times];
    const entry={size,seed,profile,scenario:scenario.name,params,status:'checking',result:null,equivalent:false,
      samples:Object.fromEntries(names.map(name=>[name,[]])),executionOrder:[],
      instrumentedServer:Object.fromEntries(names.map(name=>[name,{executionMs:[],planningMs:[],rootBuffers:[]}]))};
    report.workloads.push(entry);
    entry.result=await equivalent(client,params);entry.equivalent=true;entry.status='timing';save();
    for(let round=-warmups;round<repetitions;round++){
     const order=permutation(names,rng);if(round>=0)entry.executionOrder.push(order);
     for(const name of order){const started=performance.now();await client.query(queries[name],params);if(round>=0)entry.samples[name].push(performance.now()-started);}
    }
    entry.summary=Object.fromEntries(names.map(name=>[name,summarize(entry.samples[name])]));
    entry.plans={};
    for(let round=0;round<planRepetitions;round++)for(const name of permutation(names,rng)){
     // TIMING OFF reduces per-node clock overhead; Execution Time is still an
     // instrumented server measurement, not a subtraction from client latency.
     const plan=(await client.query('EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+queries[name],params)).rows[0]['QUERY PLAN'];
     const parsed=plan[0],sample=entry.instrumentedServer[name];
     sample.executionMs.push(parsed['Execution Time']);sample.planningMs.push(parsed['Planning Time']);
     sample.rootBuffers.push(Object.fromEntries(Object.entries(parsed.Plan).filter(([key])=>/Blocks$/.test(key))));
     if(round===0)entry.plans[name]=plan;
    }
    for(const name of names){
     const sample=entry.instrumentedServer[name];sample.executionSummary=summarize(sample.executionMs);sample.planningSummary=summarize(sample.planningMs);
     entry.summary[name].speedupVsBaseline=entry.summary.baseline.medianMs/entry.summary[name].medianMs;
    }
    entry.status='completed';save();console.log(`Completed permanent ${size} / seed ${seed} / ${profile} / ${scenario.name}`);
   }
   if(transaction){await client.query('COMMIT');transaction=false;}
  }
  report.status='completed';report.retainedDataset=report.datasets.at(-1);
 }catch(error){
  report.status='failed';report.failure={type:error.name,code:error.code||'BENCHMARK_FAILED'};process.exitCode=1;
 }finally{
  if(sandbox){
   if(transaction)await sandbox.client.query('ROLLBACK').catch(()=>{});
   try{await sandbox.client.end();report.cleanup='disconnected; permanent synthetic schema retained';}
   catch{report.cleanup='disconnect failed; schema retained';report.status='failed';process.exitCode=1;}
  }
  report.finishedAt=new Date().toISOString();save();
  console.log(`Report: ${file}`);
  if(report.schema)console.log(`Retained synthetic schema: ${report.schema}`);
  if(report.status!=='completed')console.error(`Run failed (${report.failure?.code||'CLEANUP_FAILED'}); see saved partial results.`);
 }
}
main().catch(error=>{console.error(`Permanent benchmark could not start (${error.code||error.name}). Check disposable test configuration.`);process.exitCode=1;});
