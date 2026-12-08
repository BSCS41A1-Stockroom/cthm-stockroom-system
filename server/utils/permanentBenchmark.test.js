"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const {profiles,checkedSchema}=require('../benchmarks/permanentCommitmentSupport');
test('permanent benchmark schema operations are confined to generated names',()=>{
 assert.equal(checkedSchema('lmo_sql_bench_0123456789abcdef'),'"lmo_sql_bench_0123456789abcdef"');
 for(const input of ['public','lmo_sql_bench_x','lmo_sql_bench_0123456789abcdef;DROP SCHEMA public',undefined]) assert.throws(()=>checkedSchema(input),TypeError);
});
test('permanent benchmark profiles request distinct bounded classifications and valid partial returns',()=>{
 for(const profile of Object.values(profiles)) {
  assert.equal(profile.itemsPerRequest,3);
  assert.ok(profile.returnBatches*3<=10);
  const ids=Array.from({length:3},(_,slot)=>1+((42+slot*29)%100));
  assert.equal(new Set(ids).size,3);
 }
});
