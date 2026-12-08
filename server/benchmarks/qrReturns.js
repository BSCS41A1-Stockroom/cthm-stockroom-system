'use strict';
// From server/: node benchmarks/qrReturns.js [--local]. Local: set PGLITE_MODULE
// to an installed @electric-sql/pglite package. Default: disposable TEST_DATABASE_URL.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks'),{createHash}=require('node:crypto'),os=require('node:os');
const {databaseConfig,summarize,random}=require('./commitmentSupport');
const root=path.resolve(__dirname,'../..'), file=path.join(root,'server/utils/qrReturnQueries.js');
const hash=s=>createHash('sha256').update(s).digest('hex');
// The original SQL and the optimized version both live in utils/qrReturnQueries.js;
// the app runs the optimized one. sourceHash below fingerprints that module.
const controller=fs.readFileSync(file,'utf8');
const {queries:qrQueries}=require('../utils/qrReturnQueries');
const baseline=qrQueries.baseline, filtered=qrQueries.filtered;
const sql={baseline,filtered}, bind=s=>s.replaceAll('public.','pg_temp.');
const names=Object.keys(sql), sizes=[1000,10000,100000],repetitions=30,warmups=5,planReps=3,seed=9547;
const fixture=`
CREATE TEMP TABLE borrow_requests(id bigint PRIMARY KEY,user_id uuid,status text,department_id bigint,borrow_date date,return_date date,purpose text);
CREATE TEMP TABLE inventory(id bigint PRIMARY KEY,item_name text,tracking_type text);
CREATE TEMP TABLE borrow_request_items(request_id bigint,inventory_id bigint,quantity integer,PRIMARY KEY(request_id,inventory_id));
CREATE TEMP TABLE borrowing_return_items(request_id bigint,inventory_id bigint,good_quantity integer,damaged_quantity integer,missing_quantity integer);
CREATE TEMP TABLE inventory_assets(id bigint PRIMARY KEY,asset_number text,serial_number text);
CREATE TEMP TABLE borrowing_asset_assignments(request_id bigint,inventory_id bigint,asset_id bigint,returned_at timestamptz);
CREATE INDEX ON borrow_requests(user_id,status,id) WHERE status IN ('Pending','Validated','Approved','Borrowed');
CREATE INDEX ON borrowing_return_items(request_id,inventory_id);
CREATE INDEX ON borrowing_return_items(inventory_id,request_id);
CREATE INDEX ON borrowing_asset_assignments(request_id,inventory_id);
`;
const tables=['borrow_requests','inventory','borrow_request_items','borrowing_return_items','inventory_assets','borrowing_asset_assignments'];
const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const scenario=[
 {name:'Fully accounted',user:1,dept:null,ids:[]},
 {name:'One partial',user:2,dept:7,ids:[2]},
 {name:'Multiple (all departments)',user:3,dept:null},
 {name:'Multiple (department 7)',user:3,dept:7}
];
// Days tie in pairs; ids 10 and 11 are already fully accounted. LIMIT is applied last.
const day=i=>Math.floor((i-10)/2)%8;
function ordered(dept){return Array.from({length:24},(_,k)=>10+k).filter(i=>i>=12&&(dept===null||i%3!==0)).sort((a,b)=>day(a)-day(b)||a-b).slice(0,20);}
scenario[2].ids=ordered(null);scenario[3].ids=ordered(7);
const targetSetup=`
INSERT INTO inventory VALUES (1,'Spoon','bulk'),(2,'Mixer','serialized');
INSERT INTO borrow_requests VALUES
 (1,'${uid(1)}','Borrowed',7,'2026-01-01','2026-01-12','fixture'),
 (2,'${uid(2)}','Borrowed',7,'2026-01-01','2026-01-12','fixture'),
 (3,'${uid(2)}','Approved',7,'2026-01-01','2026-01-12','fixture');
INSERT INTO borrow_requests SELECT i,'${uid(3)}','Borrowed',CASE WHEN i%3=0 THEN 8 ELSE 7 END,
 DATE '2026-01-01',DATE '2026-01-10'+(((i-10)/2)%8),'fixture' FROM generate_series(10,33) i;
INSERT INTO borrow_request_items SELECT id,1,5 FROM borrow_requests;
INSERT INTO borrow_request_items VALUES(2,2,3);
INSERT INTO borrowing_return_items SELECT id,1,CASE WHEN id IN(1,10,11) THEN 5 ELSE 1 END,0,0 FROM borrow_requests;
INSERT INTO borrowing_return_items VALUES(2,1,0,1,1),(2,2,1,0,0);
INSERT INTO inventory_assets VALUES(1,'M-002','SN2'),(2,'M-001','SN1'),(3,'M-003','SN3');
INSERT INTO borrowing_asset_assignments VALUES(2,2,1,NULL),(2,2,2,NULL),(2,2,3,'2026-01-04');
`;
// 27 target requests + two extra return rows. Every tenth unrelated request
// remains borrowed. Last background request can have fewer than three returns.
function background(n){const b=n-29, count=Math.ceil(b/3);return `
INSERT INTO borrow_requests SELECT 1000+i,md5('background-'||(i%1000))::uuid,CASE WHEN i%10=0 THEN 'Borrowed' ELSE 'Returned' END,7,DATE '2025-01-01',DATE '2025-01-02','history' FROM generate_series(1,${count}) i;
INSERT INTO borrow_request_items SELECT 1000+i,1,least(3,${b}-3*(i-1))+(i%10=0)::int FROM generate_series(1,${count}) i;
INSERT INTO borrowing_return_items SELECT 1001+(i-1)/3,1,1,0,0 FROM generate_series(1,${b}) i;`;}
function oracle(rows,s){
 assert.deepEqual(rows.map(r=>Number(r.id)),s.ids);
 for(const r of rows){
  const id=Number(r.id);assert.equal(r.purpose,'fixture');
  const item=(i,total,accounted,assets)=>({inventoryId:i,name:i===1?'Spoon':'Mixer',quantity:total,trackingType:i===1?'bulk':'serialized',accountedQuantity:accounted,outstandingQuantity:total-accounted,assets});
  assert.deepEqual(r.items,id===2?[item(1,5,3,[]),item(2,3,1,[{id:2,assetNumber:'M-001',serialNumber:'SN1'},{id:1,assetNumber:'M-002',serialNumber:'SN2'}])]:[item(1,5,1,[])]);
 }
}
async function connect(local){
 if(local){if(!process.env.PGLITE_MODULE)throw Error('Set PGLITE_MODULE');const {PGlite}=require(process.env.PGLITE_MODULE),db=new PGlite();await db.waitReady;
 return {query:(s,p)=>db.query(s,p),batch:s=>db.exec(s),end:()=>db.close()};}
 require('dotenv').config({path:path.join(root,'server/.env'),quiet:true});const {Client}=require('pg'),db=new Client(databaseConfig());await db.connect();
 return {query:(s,p)=>db.query(s,p),batch:s=>db.query(s),end:()=>db.end()};
}
async function run(){
const local=process.argv.includes('--local'), db=await connect(local),start=performance.now(), stamp=new Date().toISOString();
const report={stamp,engine:local?'Local PGlite (WebAssembly)':'Remote disposable PostgreSQL',node:process.version,host:{platform:os.platform(),cpu:os.cpus()[0]?.model,ramBytes:os.totalmem()},seed,repetitions,warmups,planReps,sourceHash:hash(controller),harnessHash:hash(fs.readFileSync(__filename)),sql,sqlHashes:Object.fromEntries(names.map(k=>[k,hash(sql[k])])),fixture,targetSetup,sizes,workloads:[],datasets:[]};
const dir=path.join(root,'research/sql-results');fs.mkdirSync(dir,{recursive:true});
try{await db.batch("BEGIN; SET LOCAL search_path TO pg_temp; SET LOCAL statement_timeout TO '60s';");await db.batch(fixture);
report.settings=(await db.query("SELECT version(), current_setting('work_mem') AS work_mem, current_setting('max_parallel_workers_per_gather') AS parallel_workers")).rows[0];
const rng=random(seed);
for(const size of sizes){await db.batch('TRUNCATE '+tables.map(t=>'pg_temp.'+t).join(',')+';'+targetSetup+background(size));
for(const t of tables)await db.batch('ANALYZE pg_temp.'+t);
const counts=(await db.query('SELECT '+tables.map(t=>'(SELECT count(*)::int FROM pg_temp.'+t+') AS '+t).join(','))).rows[0];assert.equal(counts.borrowing_return_items,size);
report.datasets.push({size,counts,background:background(size)});
for(const s of scenario){
const params=[uid(s.user),s.dept],q=k=>db.query(bind(sql[k]),params);
const a=(await q('baseline')).rows,b=(await q('filtered')).rows;assert.deepEqual(b,a);oracle(a,s);
const samples={baseline:[],filtered:[]},plans={baseline:[],filtered:[]};
for(let i=0;i<warmups;i++)for(const k of (i%2?names:[...names].reverse()))await q(k);
const order=Array.from({length:repetitions},(_,i)=>i%2);
for(let i=order.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[order[i],order[j]]=[order[j],order[i]];}
for(const bit of order)for(const k of (bit?names:[...names].reverse())){const t=performance.now();await q(k);samples[k].push(performance.now()-t);}
for(let i=0;i<planReps;i++)for(const k of (i%2?names:[...names].reverse()))plans[k].push((await db.query('EXPLAIN (ANALYZE,BUFFERS,TIMING OFF,FORMAT JSON) '+bind(sql[k]),params)).rows[0]['QUERY PLAN'][0]);
const stats=Object.fromEntries(names.map(k=>[k,summarize(samples[k])]));
report.workloads.push({size,scenario:s.name,params,ids:s.ids,outputHash:hash(JSON.stringify(a)),equivalent:true,order,samples,stats,plans});
console.log(size,s.name,a.length,stats.baseline.medianMs.toFixed(2),stats.filtered.medianMs.toFixed(2));
}
// Untimed checks after the measurements: no history, mixed complete/open
// items and a wrong department. Changes are rolled back before the next scale.
await db.batch('SAVEPOINT edge; DELETE FROM pg_temp.borrowing_return_items WHERE request_id=2; UPDATE pg_temp.borrow_request_items SET quantity=1 WHERE request_id=2 AND inventory_id=2; INSERT INTO pg_temp.borrowing_return_items VALUES (2,2,1,0,0)');
for(const dept of [7,8]){
 const p=[uid(2),dept],a=(await db.query(bind(baseline),p)).rows,b=(await db.query(bind(filtered),p)).rows;
 assert.deepEqual(b,a);assert.equal(a.length,dept===7?1:0);
 if(a.length)assert.deepEqual(a[0].items.map(i=>[i.inventoryId,i.accountedQuantity,i.outstandingQuantity]),[[1,0,5],[2,1,0]]);
}
await db.batch('ROLLBACK TO SAVEPOINT edge; RELEASE SAVEPOINT edge');
report.datasets.at(-1).untimedChecks=['missing return history and a fully accounted sibling retained','wrong department returns no rows'];
}
await db.batch('ROLLBACK');report.elapsedMs=performance.now()-start;report.finishedAt=new Date().toISOString();report.status='completed';
const dest=path.join(dir,'qr-returns-'+stamp.replace(/[:.]/g,'-')+'.json');fs.writeFileSync(dest,JSON.stringify(report,null,2),{flag:'wx'});console.log(dest);
}finally{await db.end();}
}
if(require.main===module)run().catch(e=>{console.error('QR benchmark failed:',e.code||e.name,e.code==='28P01'?'test login rejected':e.message?.replace(/postgres(?:ql)?:\/\/[^\s]+/gi,'[redacted]'));process.exitCode=1;});

