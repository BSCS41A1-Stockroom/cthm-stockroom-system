"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {queries,forSchema}=require('./peakDemandQueries');
const sha256=s=>require('node:crypto').createHash('sha256').update(s.replaceAll('\r\n','\n')).digest('hex');
test('peak-demand SQL matches the benchmarked versions exactly',()=>{
 // Hashes recorded in the 2026-12-08 benchmark reports (research/sql-results).
 assert.equal(sha256(queries.baseline),'0157a5c3d6aaab56081ac2c5c64d4057c5c842276f9244ea0cc144198b0d7430');
 assert.equal(sha256(queries.events),'13723ca1ee66561f300e7a2974759e8c43a835f84d5004065a36703caece8e80');
});
test('the app runs the optimized events query',async()=>{
 const {loadInventoryCommitment}=require('./inventoryCommitments');
 let statement;
 await loadInventoryCommitment({query:async sql=>{statement=sql;return {rows:[{borrowed:'0',scheduled_peak:'0',has_invalid_quantity:false}]};}},7);
 assert.equal(statement,queries.events);
});
test('research query schema binding is allowlisted',()=>{
 assert.ok(!forSchema('events','pg_temp').includes('public.'));
 for(const schema of ['public','x;drop schema public',null])assert.throws(()=>forSchema('events',schema));
 assert.throws(()=>forSchema('toString','pg_temp'));
});
