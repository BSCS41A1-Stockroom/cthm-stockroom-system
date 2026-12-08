"use strict";
require('dotenv').config({quiet:true});
const test=require('node:test');
const assert=require('node:assert/strict');
const {openSandbox,closeSandbox,random}=require('../benchmarks/commitmentSupport');
const {forSchema}=require('../utils/peakDemandQueries');
test('event-based peak demand equals original and an independent date scan',{
 skip:!process.env.TEST_DATABASE_URL||process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE!=='yes'?'Requires disposable test database and opt-in':false,
},async()=>{
 const client=await openSandbox();
 try{
  const today=(await client.query("SELECT (now() AT TIME ZONE 'Asia/Manila')::date::text AS today")).rows[0].today;
  const anchor=Date.parse(today+'T00:00:00Z');
  const date=offset=>new Date(anchor+offset*86400000).toISOString().slice(0,10);
  const rng=random(137),statuses=['Approved','Pending','Validated','Borrowed','Returned'];
  const requests=[],items=[],returns=[];
  for(let i=1;i<=120;i++){
   const start=Math.floor(rng()*30)-2, end=start+Math.floor(rng()*10);
   const quantity=1+Math.floor(rng()*10),accounted=Math.floor(rng()*13);
   requests.push({id:i,status:statuses[i%5],start,end});items.push({id:i,quantity});returns.push({id:i,accounted});
  }
  await client.query(`INSERT INTO borrow_requests SELECT id,status,borrow_date,return_date,NULL,NULL
    FROM jsonb_to_recordset($1::jsonb) AS r(id bigint,status text,borrow_date date,return_date date)`,
    [JSON.stringify(requests.map(r=>({id:r.id,status:r.status,borrow_date:date(r.start),return_date:date(r.end)})))]);
  await client.query(`INSERT INTO borrow_request_items SELECT id,1,quantity
    FROM jsonb_to_recordset($1::jsonb) AS r(id bigint,quantity integer)`,[JSON.stringify(items)]);
  await client.query(`INSERT INTO borrowing_return_items SELECT id,1,accounted,0,0
    FROM jsonb_to_recordset($1::jsonb) AS r(id bigint,accounted integer) WHERE accounted>0`,[JSON.stringify(returns)]);
  for(const excluded of [null,1,4,17]){
   const candidates=requests.filter(r=>r.id!==excluded&&['Approved','Pending','Validated','Borrowed'].includes(r.status)&&(r.status==='Borrowed'||r.start>=0));
   const scheduled=candidates.filter(r=>r.status!=='Borrowed');
   const demand=scheduled.map(candidate=>scheduled.filter(r=>r.start<=candidate.start&&r.end>=candidate.start).reduce((sum,r)=>sum+items[r.id-1].quantity,0));
   const expected={borrowed:String(candidates.filter(r=>r.status==='Borrowed').reduce((sum,r)=>sum+Math.max(0,items[r.id-1].quantity-returns[r.id-1].accounted),0)),
    scheduled_peak:String(demand.length?Math.max(...demand):0),has_invalid_quantity:candidates.some(r=>returns[r.id-1].accounted>items[r.id-1].quantity)};
   for(const name of ['baseline','events'])assert.deepEqual((await client.query(forSchema(name,'pg_temp'),[1,excluded])).rows[0],expected);
  }
  // Empty item, then positive inclusive-boundary, negative and backwards cases.
  for(const name of ['baseline','events'])assert.deepEqual((await client.query(forSchema(name,'pg_temp'),[9999,null])).rows[0],{borrowed:'0',scheduled_peak:'0',has_invalid_quantity:false});
  await client.query('TRUNCATE borrow_requests,borrow_request_items,borrowing_return_items');
  await client.query(`INSERT INTO borrow_requests VALUES
   (1,'Approved',$1,$2,NULL,NULL),(2,'Validated',$2,$3,NULL,NULL),
   (3,'Pending',$2,$1,NULL,NULL),(4,'Pending',$3,$3,NULL,NULL);
   `,[date(1),date(2),date(3)]);
  await client.query('INSERT INTO borrow_request_items VALUES(1,1,5),(2,1,2),(3,1,20),(4,1,-1)');
  for(const name of ['baseline','events'])assert.deepEqual((await client.query(forSchema(name,'pg_temp'),[1,null])).rows[0],
    {borrowed:'0',scheduled_peak:'7',has_invalid_quantity:true});
 }finally{await closeSandbox(client);}
});
