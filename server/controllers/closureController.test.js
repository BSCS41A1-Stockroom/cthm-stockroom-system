"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../config/db");
const { closureImpactNotices, notifyClosureImpact, submitAnnouncementReview, createClosure } = require("./closureController");

function response() {
  return { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

test("announcement drafts record suggestions without creating a closure", async () => {
  const oldConnect = pool.connect;
  let sql;
  pool.connect = async () => ({
    async query(statement, values) {
      if (statement.includes("INSERT INTO public.announcement_reviews")) {
        sql = statement;
        assert.equal(values[3], true);
        assert.equal(values[4], "2026-09-23");
        return { rowCount: 1, rows: [{ id: 5, status: "pending" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  });
  try {
    const res = response();
    await submitAnnouncementReview({ body: { caption: "WALANG PASOK September 23, 2026 due to typhoon", sourceUrl: "https://example.edu/post" }, user: { id: "admin" } }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
    assert.match(sql, /INSERT INTO public\.announcement_reviews/);
    assert.equal(res.body.review.status, "pending");
  } finally { pool.connect = oldConnect; }
});

test("a school announcement cannot block dates without a pending review", async () => {
  const res = response();
  await createClosure({ body: { title: "Suspended classes", startDate: "2026-09-23", sourceKind: "school_announcement" } }, res, (error) => { throw error; });
  assert.equal(res.statusCode, 422);
});

test("a partial-day announcement cannot be confirmed as a whole-day closure", async () => {
  const oldConnect = pool.connect;
  const statements = [];
  pool.connect = async () => ({
    async query(sql) {
      statements.push(sql);
      if (sql.includes("SELECT * FROM public.announcement_reviews")) return {
        rows: [{ id: 3, status: "pending", possible_suspension: true,
          caption: "All AFTERNOON onsite classes are SUSPENDED September 9, 2026",
          suspension_scope: "partial_day", source_url: "https://example.edu/post" }], rowCount: 1,
      };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  });
  try {
    const res = response();
    await createClosure({ body: { title: "Afternoon suspension", startDate: "2026-09-09",
      sourceKind: "school_announcement", sourceUrl: "https://example.edu/post", reviewId: 3 },
    user: { id: "admin" } }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 422);
    assert.equal(statements.includes("ROLLBACK"), true);
    assert.equal(statements.some((sql) => sql.includes("INSERT INTO public.calendar_closures")), false);
  } finally { pool.connect = oldConnect; }
});

// Round 7: closure notices are written by one statement, with the rows the per-notice loop wrote.
const IMPACTED = [
  { id: 11, user_id: "student-a", assigned_professor_user_id: "prof-x", status: "Approved" },
  { id: 12, user_id: "student-b", assigned_professor_user_id: "prof-x", status: "Borrowed" },
  { id: 13, user_id: "student-c", assigned_professor_user_id: null, status: "Pending" },
];

test("closure notices keep the loop's recipients, wording and order", () => {
  const notices = closureImpactNotices(IMPACTED, "Typhoon");
  assert.deepEqual(notices.map((n) => [n.recipient, n.entityId, n.title]), [
    ["student-a", "11", "Borrowing schedule affected"],
    ["prof-x", "11", "Student schedule affected"],
    ["student-b", "12", "Borrowing schedule affected"],
    ["student-c", "13", "Borrowing schedule affected"],
  ]);
  assert.match(notices[0].message, /^Your borrowing schedule is affected by Typhoon\. Contact your professor/);
  assert.match(notices[2].message, /^The date of your active borrowing is affected by Typhoon\./);
  assert.equal(notices[1].relatedPath, "/professor/requests");
  assert.equal(notices[2].relatedPath, "/my-requests");
  assert.deepEqual(closureImpactNotices([{ id: 14, user_id: null, assigned_professor_user_id: null, status: "Pending" }], "X"), []);
});

test("closure notices go out in one INSERT, and none is sent when nothing is affected", async () => {
  const calls = [];
  const client = { query: async (sql, values) => { calls.push({ sql, values }); return { rows: [], rowCount: 4 }; } };
  await notifyClosureImpact(client, [], "Typhoon");
  assert.equal(calls.length, 0);
  await notifyClosureImpact(client, IMPACTED, "Typhoon");
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /INSERT INTO public\.notifications/);
  assert.match(calls[0].sql, /WITH ORDINALITY/);
  assert.deepEqual(calls[0].values[0], ["student-a", "prof-x", "student-b", "student-c"]);
  assert.deepEqual(calls[0].values[4], ["11", "11", "12", "13"]);
});

test("confirming a closure sends its notices in one statement whatever the number of affected requests", async () => {
  const oldConnect = pool.connect;
  const statements = [];
  pool.connect = async () => ({
    async query(sql, values) {
      statements.push({ sql, values });
      if (sql.includes("INSERT INTO public.calendar_closures")) return { rows: [{ id: 9, title: "Typhoon",
        start_date: "2026-09-23", end_date: "2026-09-23", start_time: null, end_time: null }], rowCount: 1 };
      if (sql.includes("FROM public.borrow_requests")) return { rows: IMPACTED.map((request) => ({ ...request,
        borrow_date: "2026-09-23", return_date: "2026-09-23", start_time: null, end_time: null })), rowCount: 3 };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  });
  try {
    const res = response();
    await createClosure({ body: { title: "Typhoon", startDate: "2026-09-23", sourceKind: "official_holiday" },
      user: { id: "admin", role: "admin" } }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.affectedRequests, 3);
    const notices = statements.filter(({ sql }) => sql.includes("INSERT INTO public.notifications"));
    // The second one tells people with an approved room reservation, also in one statement.
    assert.deepEqual(notices.map(({ sql }) => sql.includes("room_reservations")), [false, true]);
    assert.equal(notices[0].values[0].length, 4);
    assert.equal(statements.filter(({ sql }) => sql.includes("pg_advisory_xact_lock")).length, 1);
    assert.equal(statements.at(-1).sql, "COMMIT");
  } finally { pool.connect = oldConnect; }
});

test("a closure that makes a single notice keeps the original single-row INSERT", async () => {
  const calls = [];
  const client = { query: async (sql, values) => { calls.push({ sql, values }); return { rows: [], rowCount: 1 }; } };
  await notifyClosureImpact(client, [{ id: 21, user_id: "student-z", assigned_professor_user_id: "prof-y", status: "Borrowed" }], "Typhoon");
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7\)/);
  assert.deepEqual(calls[0].values, ["student-z", "calendar_disruption", "Borrowing schedule affected",
    "The date of your active borrowing is affected by Typhoon. Contact the stockroom about the return arrangement.",
    "/my-requests", "borrowing_request", "21"]);
});
