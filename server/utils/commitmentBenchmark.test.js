"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const { databaseConfig, summarize, canonical, random } = require('../benchmarks/commitmentSupport');
test('benchmark refuses implicit or acknowledged production connection', () => {
  assert.throws(() => databaseConfig({}));
  assert.throws(() => databaseConfig({TEST_DATABASE_URL:'test'}));
  assert.throws(() => databaseConfig({TEST_DATABASE_URL:'same',DATABASE_URL:'same',SQL_BENCHMARK_ALLOW_DISPOSABLE:'yes'}));
  assert.equal(databaseConfig({TEST_DATABASE_URL:'test',SQL_BENCHMARK_ALLOW_DISPOSABLE:'yes'}).connectionString, 'test');
});
test('benchmark summaries use median and nearest-rank percentile without modifying samples', () => {
  const samples = [4,1,3,2];
  assert.deepEqual(summarize(samples), {count:4,medianMs:2.5,p95Ms:4,iqrMs:2,minMs:1,maxMs:4});
  assert.deepEqual(samples,[4,1,3,2]);
  assert.throws(() => summarize([]));
  assert.equal(summarize([5]).medianMs,5);
});
test('canonicalization preserves exact bigint strings and seeded random is reproducible', () => {
  assert.equal(canonical([{inventory_id:1,quantity:'9007199254740993',has_invalid_quantity:true}])[0].quantity, '9007199254740993');
  const a=random(17),b=random(17);
  for(let i=0;i<20;i++) assert.equal(a(),b());
});
