"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { queries } = require("./qrReturnQueries");

const sha256 = (s) => createHash("sha256").update(s.replaceAll("\r\n", "\n")).digest("hex");

test("QR return SQL matches the benchmarked versions exactly", () => {
  // Hashes recorded in the 2026-12-08 benchmark reports (research/sql-results).
  assert.equal(sha256(queries.baseline), "74209c1cb9e481e7934f8565d805da273608d2a94ab8e412d1ff627513580460");
  assert.equal(sha256(queries.filtered), "ba78a8696e2b83934116cb3974b94753d54b85f6314ceb39af530a5e807f5471");
  assert.ok(Object.isFrozen(queries));
});

test("only the return-history lookup differs from the original", () => {
  const strip = (sql) => sql.replace(/LEFT JOIN[\s\S]*?\) returned ON [^\n]*/, "<returned>");
  assert.equal(strip(queries.filtered), strip(queries.baseline));
  assert.match(queries.filtered, /LEFT JOIN LATERAL/);
  assert.doesNotMatch(queries.filtered, /GROUP BY request_id, inventory_id/);
});

