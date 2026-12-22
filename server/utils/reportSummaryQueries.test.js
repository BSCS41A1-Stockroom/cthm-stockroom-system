"use strict";
// Pins the reports-summary SQL (2026-12-22 experiment) and checks that the controller runs it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { queries, appQuery } = require("./reportSummaryQueries");

const sha256 = (s) => createHash("sha256").update(s.replaceAll("\r\n", "\n")).digest("hex");
// The baseline values equal the hashes of the six inline statements removed from
// controllers/reportController.js; statuses and mostBorrowed were not rewritten.
const pinned = {
  summary: { baseline: "96f43babbeaf3a53128d9c900fdb93f105f4ffea08fdd0670d762d82537854d3", optimized: "f7867563bd87390423b765d06b822ce7fac7c7a32566862213506da5144159ba" },
  statuses: { baseline: "467e14f93030428246adcb804a020c49bf6feb2e856382377788c6823f0553c0" },
  monthly: { baseline: "76d3a7f4beed2dd4b7a25d348fd17f42634b6f56bd439c3f22f0594cb6439a50", optimized: "1528bdde945fe3176430ef341aaf2a4f0f81eddb4eab974205cb424d0946c927" },
  mostBorrowed: { baseline: "11a0b1a1be0648b43e317024320456e9d15dcc4850dc3cc82e3fdb9bb6318ba4" },
  recent: { baseline: "33713605e8d989cca1b84e8c7381c0fd4628658dcb9e4b43dcda8d2822f163aa", optimized: "2f749e0d5e1a8896b4caca3913457a1ec498f8d94b52df0d1dbb3c388d821981" },
  upcoming: { baseline: "16d098477890c55e2f07bea0a40ac38d8ecf7452b0a8387236cc251d3354fc74", optimized: "aa48bc149ac5539b75dca782634a43f93e7e0cf94fda8a16daa366b4e26195c6" },
};

test("report summary SQL matches the benchmarked versions exactly", () => {
  assert.deepEqual(Object.keys(queries), Object.keys(pinned));
  assert.ok(Object.isFrozen(queries));
  for (const [name, versions] of Object.entries(pinned)) {
    assert.ok(Object.isFrozen(queries[name]));
    assert.deepEqual(Object.keys(queries[name]), Object.keys(versions), name);
    for (const [version, hash] of Object.entries(versions)) assert.equal(sha256(queries[name][version]), hash, `${name}.${version}`);
  }
});

test("the app runs the optimized form where there is one, otherwise the original", () => {
  for (const name of Object.keys(queries)) assert.equal(appQuery(name), queries[name].optimized ?? queries[name].baseline, name);
});

test("the reports controller runs all six statements from the module and keeps no inline copy", () => {
  const source = fs.readFileSync(path.join(__dirname, "../controllers/reportController.js"), "utf8").replaceAll("\r\n", "\n");
  for (const name of Object.keys(queries)) assert.ok(source.includes(`appQuery("${name}")`), name);
  assert.ok(source.includes('pool.query(appQuery("upcoming"), [parameters[2]])'), "upcoming takes only the department");
  for (const { baseline } of Object.values(queries)) assert.ok(!source.includes(baseline.replaceAll("\r\n", "\n").split("\n").slice(0, 3).join("\n")));
});

test("rewrites keep the original filters, ordering and limits", () => {
  const norm = (sql) => sql.replace(/\s+/g, " ").trim();
  const { summary, monthly, recent, upcoming } = queries;
  // The summary's ranged CTE and all date-free lookups are unchanged.
  for (const piece of ["WHERE borrow_date BETWEEN $1::date AND $2::date AND ($3::bigint IS NULL OR department_id=$3)",
    "COUNT(DISTINCT lower(trim(student_id))) FILTER", "maintenance.due_date < (now() AT TIME ZONE 'Asia/Manila')::date",
    "asset.next_inspection_date <= (now() AT TIME ZONE 'Asia/Manila')::date", "FROM ranged_requests"])
    assert.ok(norm(summary.optimized).includes(norm(piece)), piece);
  // Date ranges become half-open timestamp ranges in Manila time; no ::date cast on a column remains.
  assert.doesNotMatch(summary.optimized, /\((?:receipt|maintenance|returned_items)\.\w+ AT TIME ZONE 'Asia\/Manila'\)::date/);
  assert.equal((summary.optimized.match(/< \(\$2::date \+ 1\)::timestamp AT TIME ZONE 'Asia\/Manila'/g) || []).length, 2);
  for (const sql of [monthly.optimized, recent.optimized])
    assert.match(norm(sql), /borrow_date BETWEEN \$1::date AND \$2::date AND \(\$3::bigint IS NULL OR (requests\.)?department_id ?= ?\$3\)/);
  assert.match(norm(recent.optimized), /ORDER BY requests\.created_at DESC, requests\.id DESC LIMIT 5$/);
  assert.match(norm(upcoming.optimized), /ORDER BY requests\.borrow_date, requests\.id LIMIT 5$/);
  assert.match(norm(upcoming.optimized), /requests\.status IN \('Approved', 'Borrowed'\)/);
});

test("migration 051 only adds the two indexes", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../migrations/051_report_summary_indexes.sql"), "utf8").replace(/--.*$/gm, "");
  const statements = sql.split(";").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  assert.deepEqual(statements, ["begin",
    "create index if not exists borrowing_return_items_created_idx on public.borrowing_return_items(created_at)",
    "create index if not exists borrow_requests_created_idx on public.borrow_requests(created_at desc, id desc)",
    "commit"]);
});
