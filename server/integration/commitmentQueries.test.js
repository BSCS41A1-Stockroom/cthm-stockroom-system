"use strict";
require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert/strict');
const {openSandbox, closeSandbox, equivalent} = require('../benchmarks/commitmentSupport');

test('PostgreSQL query alternatives preserve quantities and invalid flags', {
  skip: !process.env.TEST_DATABASE_URL || process.env.SQL_BENCHMARK_ALLOW_DISPOSABLE !== 'yes'
    ? 'Requires disposable TEST_DATABASE_URL and SQL_BENCHMARK_ALLOW_DISPOSABLE=yes' : false,
}, async () => {
  const client = await openSandbox();
  try {
    // Deliberately permissive temporary schema exercises fail-closed behavior
    // for malformed legacy rows, without weakening production constraints.
    await client.query(`INSERT INTO borrow_requests VALUES
      (1,'Borrowed','2020-01-01','2020-01-02',NULL,NULL),
      (2,'Approved','2026-10-20','2026-10-20','09:00','11:00'),
      (3,'Pending','2026-10-20','2026-10-20','11:00','12:00'),
      (4,'Cancelled','2026-10-20','2026-10-20',NULL,NULL),
      (5,'Validated','2026-10-20','2026-10-21',NULL,NULL),
      (6,'Borrowed','2026-10-20','2026-10-20',NULL,NULL);
      INSERT INTO borrow_request_items VALUES
      (1,1,10),(2,1,4),(3,1,2),(4,1,100),(5,2,3),(6,3,2),
      (6,4,NULL),(6,5,0),(6,6,-1),(6,7,4),(6,8,5),(6,9,4),
      (6,10,5),(6,10,5),(6,11,4),(6,12,4);
      INSERT INTO borrowing_return_items VALUES
      (1,1,2,1,0),(1,1,1,0,0),(6,3,3,0,0),(6,7,4,0,0),
      (6,8,1,1,1),(6,9,-1,0,0),(6,10,1,0,0),
      (6,11,NULL,1,0),(6,12,0,1,1);`);
    const base = [['1'],['Pending','Validated','Approved'],'2026-10-20','2026-10-20','09:00','11:00'];
    assert.deepEqual(await equivalent(client, base), [{inventory_id:'1',quantity:'10',has_invalid_quantity:false}]);
    const variants = [
      [[],...base.slice(1)], [['999'],...base.slice(1)],
      [['1'],base[1],base[2],base[3],'11:00','12:00'],
      [['1','2'],base[1],base[2],base[3],null,null],
      [['2'],base[1],'2026-10-22','2026-10-21',null,null],
      [['1'],[],base[2],base[3],null,null],
      [['1'],base[1],'2026-10-25','2026-10-24',null,null],
      [Array.from({length:10},(_,i)=>String(i+3)),...base.slice(1)],
    ];
    for (const params of variants) await equivalent(client, params);
    const invalid = await equivalent(client, [['3','4','5','6','9'],...base.slice(1)]);
    assert.ok(invalid.every(row => row.has_invalid_quantity));
    assert.deepEqual(await equivalent(client, [['10'],...base.slice(1)]),
      [{inventory_id:'10',quantity:'8',has_invalid_quantity:false}]);
    assert.deepEqual(await equivalent(client, [['7'],...base.slice(1)]),
      [{inventory_id:'7',quantity:'0',has_invalid_quantity:false}]);
  } finally { await closeSandbox(client); }
});
