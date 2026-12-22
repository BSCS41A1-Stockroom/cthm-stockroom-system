"use strict";
require('dotenv').config({quiet:true});
const test=require('node:test');
const assert=require('node:assert/strict');
const {openPermanent,loadDataset,removeTestSchema}=require('../benchmarks/permanentCommitmentSupport');
const {equivalent,canonical}=require('../benchmarks/commitmentSupport');
const {canonicalInventoryIds,queryFor}=require('../utils/commitmentQueries');

// Independent direct scan for these positive, bounded fixtures. No query-template
// logic, planner estimates or production overlap helpers are reused.
function oracle(requests,items,returns,params) {
  const byId=new Map(requests.map(r=>[r.id,r]));
  const returned=new Map();
  for(const r of returns) {
    const key=r.request_id+':'+r.inventory_id;
    returned.set(key,(returned.get(key)||0n)+BigInt(r.good_quantity+r.damaged_quantity+r.missing_quantity));
  }
  const stamp=(date,time)=>Date.parse(date+'T'+(time||'00:00:00')+'Z');
  const start=stamp(params[3],params[4]);
  const end=stamp(params[2],params[5])+(params[5]==null?86400000:0);
  const totals=new Map();
  for(const item of items) {
    if(!params[0].includes(String(item.inventory_id)))continue;
    const r=byId.get(item.request_id);
    const rstart=stamp(r.borrow_date,r.start_time);
    const rend=stamp(r.return_date,r.end_time)+(r.end_time==null?86400000:0);
    if(r.status!=='Borrowed' && !(params[1].includes(r.status)&&rstart<end&&rend>start))continue;
    const accounted=returned.get(item.request_id+':'+item.inventory_id)||0n;
    const quantity=BigInt(item.quantity);
    const committed=r.status==='Borrowed'?(quantity>accounted?quantity-accounted:0n):quantity;
    const row=totals.get(String(item.inventory_id))||{inventory_id:String(item.inventory_id),quantity:0n,has_invalid_quantity:false};
    row.quantity+=committed;
    row.has_invalid_quantity ||= accounted<0n || accounted>quantity;
    totals.set(row.inventory_id,row);
  }
  return canonical([...totals.values()]);
}
test('permanent-table SQL alternatives match an independent scan across seeded multi-item data',{
 skip:!process.env.TEST_DATABASE_URL||process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE!=='yes'?'Requires disposable test database and opt-in':false,
},async()=>{
 const sandbox=await openPermanent();
 try {
  for(const seed of [42,137]) for(const profile of ['uniformLight','hotHeavy']) {
   const meta=await loadDataset(sandbox,50,seed,profile);
   assert.equal(Number(meta.counts.items),150);
   assert.ok(meta.storage.every(row=>row.relpersistence==='p'));
   const requests=(await sandbox.client.query('SELECT id,status,borrow_date::text,return_date::text,start_time::text,end_time::text FROM borrow_requests')).rows;
   const items=(await sandbox.client.query('SELECT request_id,inventory_id,quantity FROM borrow_request_items')).rows;
   const returns=(await sandbox.client.query('SELECT request_id,inventory_id,good_quantity,damaged_quantity,missing_quantity FROM borrowing_return_items')).rows;
   for(const params of [
    [['1','2','3','4','5','6','7','8','9','10'],['Pending','Validated','Approved'],'2026-10-20','2026-10-20','09:00','11:00'],
    [['1','2','3','4','5','6','7','8','9','10'],['Pending','Validated','Approved'],'2026-10-31','2026-10-01',null,null],
    [['9999'],['Pending','Validated','Approved'],'2026-10-31','2026-10-01',null,null],
   ])assert.deepEqual(await equivalent(sandbox.client,params),oracle(requests,items,returns,params),`seed=${seed}, profile=${profile}`);
   // Dropping ids that are not a bigint's canonical text never changes the original's
   // result, so the indexed strategy may require canonical ids (commitmentParameters).
   const raw=['abc','007',' 2','+3','-0','1','5','99999999999999999999','9223372036854775808',''];
   const rawParams=[raw,['Pending','Validated','Approved'],'2026-10-31','2026-10-01',null,null];
   const canonicalParams=[canonicalInventoryIds(raw),...rawParams.slice(1)];
   assert.deepEqual(canonicalParams[0],['1','5']);
   const original=canonical((await sandbox.client.query(queryFor('baseline'),rawParams)).rows);
   assert.deepEqual(await equivalent(sandbox.client,canonicalParams),original);
   assert.deepEqual(original,oracle(requests,items,returns,rawParams));
  }
 }finally{
  try{await removeTestSchema(sandbox);}finally{await sandbox.client.end();}
 }
});
