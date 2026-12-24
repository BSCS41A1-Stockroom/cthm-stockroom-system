"use strict";
// Pins the calendar-event SQL (2026-12-22 experiment) and checks how the controller runs it.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const pool = require("../config/db");
const { queries, reference, ownEvents } = require("./calendarEventQueries");
const { eventWindow, listEvents } = require("../controllers/calendarController");

const sha256 = (s) => createHash("sha256").update(s.replaceAll("\r\n", "\n")).digest("hex");
// The baseline hash equals the hash of the inline statement removed from calendarController.js.
const pinned = {
  baseline: "494b297ea973ffd4109c7ea65efedb9d828626c70200ffee86421e6c1ab73f8f",
  optimized: "26f0b28295745cc977b0c75918b85294256e7531955d98cd779e45c5def17a4c",
};

test("calendar event SQL matches the benchmarked versions exactly", () => {
  assert.ok(Object.isFrozen(queries));
  assert.deepEqual(Object.keys(queries), Object.keys(pinned));
  for (const [version, hash] of Object.entries(pinned)) assert.equal(sha256(queries[version]), hash, version);
});

test("the windowed query keeps the original columns, scope rule and ordering", () => {
  const norm = (sql) => sql.replace(/\s+/g, " ").trim();
  const order = "ORDER BY events.event_date, events.start_time NULLS FIRST, events.id";
  for (const sql of [queries.baseline, queries.optimized]) {
    assert.ok(norm(sql).startsWith("SELECT events.*, rooms.name AS room_name"));
    assert.ok(norm(sql).endsWith(order));
    assert.ok(norm(sql).includes("($1::boolean=false OR (events.room_id IS NULL AND events.borrow_request_id IS NULL)"));
    assert.ok(norm(sql).includes("rooms.department_id=$2::bigint"));
  }
  assert.ok(norm(queries.optimized).includes("($3::date IS NULL OR events.event_date >= $3::date)"));
  assert.ok(norm(queries.optimized).includes("($4::date IS NULL OR events.event_date <= $4::date)"));
  assert.ok(norm(reference).includes(norm(queries.baseline)), "the reference wraps the original query");
});

test("the controller keeps no inline copy of the original query", () => {
  const source = fs.readFileSync(path.join(__dirname, "../controllers/calendarController.js"), "utf8").replaceAll("\r\n", "\n");
  assert.ok(source.includes("calendarEventQueries.optimized"));
  assert.ok(!source.includes("LEFT JOIN borrow_requests request ON request.id=events.borrow_request_id"));
});

test("event window: optional, inclusive, validated dates", () => {
  assert.deepEqual(eventWindow({}), { from: null, to: null, reasons: [] });
  assert.deepEqual(eventWindow({ from: " ", to: "" }), { from: null, to: null, reasons: [] });
  assert.deepEqual(eventWindow({ from: "2026-12-01" }), { from: "2026-12-01", to: null, reasons: [] });
  assert.deepEqual(eventWindow({ from: "2026-12-01", to: "2026-12-01" }).reasons, []);
  assert.deepEqual(eventWindow({ from: "2026-02-30" }).reasons, ["from must be a date (YYYY-MM-DD)."]);
  assert.deepEqual(eventWindow({ to: "12/01/2026" }).reasons, ["to must be a date (YYYY-MM-DD)."]);
  assert.deepEqual(eventWindow({ from: "2026-12-02", to: "2026-12-01" }).reasons, ["from must not be after to."]);
});

async function call(query, user = { role: "professor", department_id: 3 }) {
  const original = pool.query;
  const calls = [];
  pool.query = async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: 1 }] }; };
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  try { await listEvents({ query, user }, res, (error) => { throw error; }); }
  finally { pool.query = original; }
  return { res, calls };
}

test("listEvents runs the windowed query with the window, or no window when none is asked for", async () => {
  const all = await call({});
  assert.equal(all.calls[0].sql, queries.optimized);
  assert.deepEqual(all.calls[0].params, [false, 3, null, null]);
  assert.deepEqual(all.res.body, { events: [{ id: 1 }] });
  const staff = await call({ from: "2026-12-01", to: "2026-12-31" }, { role: "staff", department_id: 5 });
  assert.deepEqual(staff.calls[0].params, [true, 5, "2026-12-01", "2026-12-31"]);
});

test("listEvents gives only general and own events to roles without calendar oversight", async () => {
  for (const role of ["student", "department_head", "unknown"]) {
    const { calls } = await call({ from: "2026-12-01" }, { id: "user-1", role, department_id: 3 });
    assert.equal(calls[0].sql, ownEvents, role);
    assert.deepEqual(calls[0].params, ["user-1", "2026-12-01", null], role);
  }
  for (const role of ["professor", "staff", "admin"]) {
    assert.equal((await call({}, { id: "user-1", role, department_id: 3 })).calls[0].sql, queries.optimized, role);
  }
});

test("listEvents rejects an invalid window without querying", async () => {
  const bad = await call({ from: "2026-12-31", to: "2026-12-01" });
  assert.equal(bad.res.statusCode, 422);
  assert.equal(bad.res.body.error, "INVALID_DATE_RANGE");
  assert.equal(bad.calls.length, 0);
});
