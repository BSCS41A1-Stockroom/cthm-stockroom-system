"use strict";
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { queries, queryFor, commitmentParameters, canonicalInventoryIds } = require('./commitmentQueries');

test('production baseline matches the preserved original SQL exactly except line endings', () => {
  const original = fs.readFileSync(path.join(__dirname, '../../research/sql-baseline/2026-10-23/04-inventory-commitments.sql'), 'utf8');
  assert.equal(queryFor().replaceAll('\r\n', '\n'), original.replaceAll('\r\n', '\n'));
});
test('strategy lookup is allowlisted and does not accept inherited properties', () => {
  for (const name of Object.keys(queries)) assert.equal(queryFor(name), queries[name]);
  for (const name of ['toString', '__proto__', 'bogus', null]) assert.throws(() => queryFor(name), TypeError);
  assert.ok(Object.isFrozen(queries));
});
test('bindings retain original order and distinguish null times', () => {
  assert.deepEqual(commitmentParameters(['7'], {borrowDate:'2026-10-20',returnDate:'2026-10-21',startTime:null,endTime:null}),
    [['7'], ['Pending','Validated','Approved'], '2026-10-21','2026-10-20',null,null]);
});
test('alternatives retain original casts, invalid-data guards and outstanding branch', () => {
  for (const [name, sql] of Object.entries(queries)) {
    if (name !== 'perCandidateIndexed') assert.match(sql, /bri.inventory_id::text = ANY\(\$1::text\[\]\)/);
    assert.match(sql, /br.status = 'Borrowed' OR/);
    assert.match(sql, /has_invalid_quantity/);
    assert.match(sql, /GREATEST\(bri.quantity - COALESCE\(returned.accounted, 0\), 0\)/);
    assert.match(sql, /\$6::time IS NULL/);
  }
  assert.match(queries.candidateRestricted, /WHERE EXISTS/);
  assert.match(queries.perCandidate, /LEFT JOIN LATERAL/);
});
test('perCandidateIndexed differs from perCandidate only in the index-usable item filter', () => {
  assert.equal(queries.perCandidateIndexed, queries.perCandidate.replace('bri.inventory_id::text = ANY($1::text[])', 'bri.inventory_id = ANY($1::text[]::bigint[])'));
  assert.doesNotMatch(queries.perCandidateIndexed, /inventory_id::text/);
});
test('only ids that can equal a bigint\'s text form are passed to the commitment query', () => {
  assert.deepEqual(canonicalInventoryIds(['1','007',' 2','+3','-0','0','-5','abc','','12x','9223372036854775807','9223372036854775808','-9223372036854775808','-9223372036854775809','99999999999999999999']),
    ['1','0','-5','9223372036854775807','-9223372036854775808']);
  assert.deepEqual(commitmentParameters(['7','x'], {borrowDate:'2026-10-20',returnDate:'2026-10-21',startTime:null,endTime:null})[0], ['7']);
});
test('borrow validation runs the perCandidateIndexed strategy chosen by the benchmarks', () => {
  const source = fs.readFileSync(path.join(__dirname, '../controllers/borrowController.js'), 'utf8');
  const calls = source.match(/queryFor\("[A-Za-z]+"\)/g) ?? [];
  assert.deepEqual(calls, ['queryFor("perCandidateIndexed")']);
});
