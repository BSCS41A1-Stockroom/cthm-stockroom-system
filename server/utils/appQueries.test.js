"use strict";
// Pins the 2026-12-22 originals and optimized versions to the SHA-256 values recorded in
// the benchmark report, and checks that the app runs the optimized versions.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const sha256 = (s) => createHash("sha256").update(s.replaceAll("\r\n", "\n")).digest("hex");
const modules = {
  borrowRequestListQueries: { controller: "borrowController.js", use: "borrowListQueries.optimized" },
  notificationQueries: { controller: "notificationController.js", use: "notificationQueries.optimized" },
  auditLogQueries: { controller: "auditController.js", use: "auditQueryFor(values)" },
  deadlineReminderQueries: { controller: "overdueController.js", use: "deadlineReminderQueries.baseline" }, // index-only fix
};
// Recorded in research/sql-results/app-queries-2026-12-22T11-07-53-781Z-dca5df.json.
// The baseline values also equal the hashes of the inline SQL removed from the controllers.
const pinned = {
  borrowRequestListQueries: { baseline: "b3da85733f5251ca0d30a04c804698dad25c76bc1c8997da5f3c3ce9ffa4ff68", optimized: "c0037e1842733d18f12905398427cea08a4534a83e82c2fd55d48dcbdb889cd8" },
  notificationQueries: { baseline: "2e77ed3feba358c7a5d8b8624d04754cf54c98bfdd1d50377ee56b278a3ae132", optimized: "11f668404bc2c7ecc3344d7c72e82dcfa04dc94265e53c931c4f516be2ba41aa" },
  auditLogQueries: { baseline: "c36002fa66b6a494334031f82ddfdf54a5ae90989b19e3e1f7fc1ae4132a3acd", optimized: "7737691a6817cfdd3ed924afab9b3e3810f03a76df9b58a4c01118ea592c8611", optimizedSearch: "3d6a8574ccedc5914bf97a57b3abbc8bd1a6800730de6f8d89aa930a9ab54dd4" },
  deadlineReminderQueries: { baseline: "5d864002cf65544a2dc947479af8895630966909b196fc9d3a1d5e6ab59a3dbf", optimized: "ea57f3c704f64c5e13e933febc8d59e62ec73243497b0adb81624750de835c42" },
};

for (const [name, info] of Object.entries(modules)) {
  const { queries } = require(`./${name}`);
  test(`${name}: SQL matches the benchmarked versions exactly`, () => {
    assert.deepEqual(Object.keys(queries), Object.keys(pinned[name]));
    assert.ok(Object.isFrozen(queries));
    for (const key of Object.keys(queries)) assert.equal(sha256(queries[key]), pinned[name][key], key);
  });
  test(`${name}: the app runs the chosen version and no inline copy of the original`, () => {
    const source = fs.readFileSync(path.join(__dirname, "../controllers", info.controller), "utf8").replaceAll("\r\n", "\n");
    assert.ok(source.includes(info.use));
    const firstLine = queries.baseline.split("\n")[0];
    assert.ok(!source.includes(queries.baseline.split("\n").slice(0, 3).join("\n")), `inline original still in ${info.controller}: ${firstLine}`);
  });
}

test("rewrites keep the filters, ordering and limits of the originals", () => {
  const tail = (sql) => sql.slice(sql.lastIndexOf("WHERE ("));
  const list = require("./borrowRequestListQueries").queries;
  assert.equal(tail(list.optimized).replace(/\s+/g, " "), tail(list.baseline).replace(/GROUP BY[^\n]*\n/, "").replace(/\s+/g, " "));
  assert.doesNotMatch(list.optimized, /GROUP BY request_id, inventory_id/);

  const notes = require("./notificationQueries").queries;
  assert.match(notes.optimized, /FROM public\.notifications WHERE recipient_user_id = \$1\s+ORDER BY created_at DESC, id DESC LIMIT 30$/);
  assert.doesNotMatch(notes.optimized, /over\(\)/);

  const { queries: audit, auditQueryFor } = require("./auditLogQueries");
  assert.equal(tail(audit.optimized), tail(audit.baseline));
  assert.doesNotMatch(audit.optimized, /over\(\)/);
  assert.doesNotMatch(audit.optimizedSearch, /over\(\)/);
  assert.equal(auditQueryFor(["", "", "", 25, 0]), audit.optimized);
  assert.equal(auditQueryFor(["", "", "x", 25, 0]), audit.optimizedSearch);

  const due = require("./deadlineReminderQueries").queries;
  const strip = (sql) => sql.replace(/LEFT JOIN[\s\S]*?\) returned ON [^\n]*(\n\s+AND returned\.inventory_id = items\.inventory_id)?/, "<returned>");
  assert.equal(strip(due.optimized), strip(due.baseline));
  assert.match(due.optimized, /FOR UPDATE OF request$/);
});

test("migration 050 only adds indexes", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../migrations/050_query_performance_indexes.sql"), "utf8").replace(/--.*$/gm, "");
  const statements = sql.split(";").map((s) => s.trim()).filter(Boolean);
  assert.deepEqual(statements.filter((s) => !/^create index if not exists \w+\s+on public\.\w+\(/i.test(s)), ["begin", "commit"]);
  assert.equal(statements.length, 6);
});
