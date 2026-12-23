"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { authorizedCronRequest, EXPIRE_REQUESTS, EXPIRY_DUE_PROBE, expireDueRequests, processExpiredClaims, processUpcomingDeadlines, processOverdueBorrowings } = require("./overdueController");

// Round 11: the expiry's writes go in one statement (EXPIRE_REQUESTS); `written` is its result row.
function expiryClient(requests, written = { notices: requests.filter((r) => r.user_id).length, short: null, items: null }) {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("WHERE status IN ('Pending','Validated','Approved')")) return { rowCount: requests.length, rows: requests };
      if (sql === EXPIRE_REQUESTS) return { rowCount: 1, rows: [written] };
      return { rowCount: 0, rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); },
  };
  return { calls, pool: { connect: async () => client } };
}

test("expires every stale unfulfilled request and releases reservations atomically", async () => {
  const { calls, pool } = expiryClient([{ id: "8", user_id: "student-user", status: "Pending" }, { id: "1234", user_id: null, status: "Approved" }]);
  assert.deepEqual(await processExpiredClaims(pool), { processed: 2, notificationsCreated: 1, skipped: false });
  assert.deepEqual(calls.map((call) => (call.sql === EXPIRE_REQUESTS ? "EXPIRE" : call.sql.includes("FOR UPDATE") ? "SELECT" : call.sql.slice(0, 8))),
    ["BEGIN", "SELECT p", "SELECT", "EXPIRE", "COMMIT", "RELEASE"]);
  const [ids, users, statuses, messages, keys] = calls[3].values;
  assert.deepEqual(ids, ["8", "1234"]);
  assert.deepEqual(users, ["student-user", null]);
  assert.deepEqual(statuses, ["Pending", "Approved"]);
  assert.equal(messages[0], "BR-008 was not completed before its scheduled borrowing date passed. Its reservation has been released.");
  assert.ok(messages[1].startsWith("BR-1234 was not"), "an id longer than three digits is not cut");
  assert.deepEqual(keys, ["request-expired:8:student-user", "request-expired:1234:null"]);
});

test("sends the same expiry statements for 1 or 300 expired requests, and none when nothing expired", async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ id: String(i + 1), user_id: `u${i}`, status: "Pending" }));
  const one = expiryClient(many.slice(0, 1));
  const lots = expiryClient(many);
  assert.equal((await processExpiredClaims(one.pool)).processed, 1);
  assert.equal((await processExpiredClaims(lots.pool)).processed, 300);
  assert.equal(one.calls.length, lots.calls.length);
  const none = expiryClient([]);
  assert.deepEqual(await processExpiredClaims(none.pool), { processed: 0, notificationsCreated: 0, skipped: false });
  assert.ok(!none.calls.some((call) => call.sql === EXPIRE_REQUESTS));
});

test("expiry rolls back and names the request the per-request loop would have stopped at", async () => {
  const requests = [{ id: "3", user_id: "a", status: "Pending" }, { id: "5", user_id: "b", status: "Pending" }, { id: "9", user_id: "c", status: "Approved" }];
  // Item 7 has 4 units reserved: request 3 takes 2, request 5 takes 1 (total 3), request 9 takes 2 (total 5 > 4).
  const items = [{ request: "3", inventory: "7", quantity: 2 }, { request: "5", inventory: "2", quantity: 9 }, { request: "5", inventory: "7", quantity: 1 },
    { request: "9", inventory: "7", quantity: 2 }];
  const { calls, pool } = expiryClient(requests, { notices: 3, short: [{ id: "7", reserved: 4 }], items });
  await assert.rejects(processExpiredClaims(pool), { message: "Inventory reservation is inconsistent for expired request '9'." });
  assert.deepEqual(calls.slice(-2).map((call) => call.sql), ["ROLLBACK", "RELEASE"]);
  // No units reserved at all (NULL): the first request that holds the item.
  const nulls = expiryClient(requests, { notices: 3, short: [{ id: "2", reserved: null }], items });
  await assert.rejects(processExpiredClaims(nulls.pool), { message: "Inventory reservation is inconsistent for expired request '5'." });
});

test("creates one early warning per due-date threshold and only for outstanding borrowed items", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("JOIN public.calendar_events due")) return { rowCount: 3, rows: [
        { id: 12, user_id: "student-user", due_date: "2026-09-16", days_remaining: 3, units_outstanding: 2 },
        { id: 7, user_id: "other-user", due_date: "2026-09-13", days_remaining: 0, units_outstanding: 1 },
        { id: 1234, user_id: "third-user", due_date: "2026-09-14", days_remaining: 1, units_outstanding: 4 },
      ] };
      if (sql.includes("INSERT INTO public.notifications")) return { rowCount: 2, rows: [] };
      return { rows: [], rowCount: 0 };
    },
    release() { calls.push({ sql: "RELEASE" }); },
  };

  assert.deepEqual(await processUpcomingDeadlines({ connect: async () => client }), {
    processed: 3, notificationsCreated: 2, skipped: false,
  });
  // Round 6: all reminders in one INSERT, built from arrays in the row order of the query.
  const inserts = calls.filter((call) => call.sql.includes("INSERT INTO public.notifications"));
  assert.equal(inserts.length, 1);
  const [reminder] = inserts;
  assert.match(reminder.sql, /ON CONFLICT \(notification_key\).*DO NOTHING/s);
  assert.deepEqual(reminder.values[0], ["12", "7", "1234"]);
  assert.deepEqual(reminder.values[2], ["Borrowing return reminder", "Borrowing due today", "Borrowing return reminder"]);
  assert.equal(reminder.values[3][0], "BR-012 is due in 3 day(s) (2026-09-16). 2 unit(s) remain outstanding.");
  assert.equal(reminder.values[3][1], "BR-007 is due today (2026-09-13). 1 unit(s) remain outstanding.");
  assert.equal(reminder.values[3][2], "BR-1234 is due in 1 day(s) (2026-09-14). 4 unit(s) remain outstanding.");
  assert.deepEqual(reminder.values[4], ["return-due:12:2026-09-16:3:student-user", "return-due:7:2026-09-13:0:other-user",
    "return-due:1234:2026-09-14:1:third-user"]);
  assert.ok(calls.some((call) => call.sql === "COMMIT"));
});

test("sends no reminder insert when nothing is due", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  assert.deepEqual(await processUpcomingDeadlines({ connect: async () => client }), {
    processed: 0, notificationsCreated: 0, skipped: false,
  });
  assert.equal(calls.some((sql) => sql.includes("INSERT INTO")), false);
  assert.deepEqual(calls.filter((sql) => !sql.includes("calendar_events")), ["BEGIN", calls[1], "COMMIT"]);
});

test("skips deadline reminders when another run holds the lock", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: false }] };
      return { rows: [], rowCount: 0 };
    },
    release() { calls.push("RELEASE"); },
  };
  assert.deepEqual(await processUpcomingDeadlines({ connect: async () => client }), {
    processed: 0, notificationsCreated: 0, skipped: true,
  });
  assert.ok(calls.includes("ROLLBACK"));
  assert.equal(calls.some((sql) => sql.includes("JOIN public.calendar_events due")), false);
});

test("accepts only an exact bearer cron secret", () => {
  assert.equal(authorizedCronRequest("Bearer correct-secret", "correct-secret"), true);
  assert.equal(authorizedCronRequest("Bearer wrong-secret", "correct-secret"), false);
  assert.equal(authorizedCronRequest("correct-secret", "correct-secret"), false);
  assert.equal(authorizedCronRequest("Bearer correct-secret", ""), false);
});

test("skips safely when another overdue job owns the advisory lock", async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: false }] };
      return { rows: [], rowCount: 0 };
    },
    release() { calls.push("RELEASE"); },
  };
  const result = await processOverdueBorrowings({ connect: async () => client });
  assert.deepEqual(result, { processed: 0, notificationsCreated: 0, skipped: true });
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(calls.includes("RELEASE"));
});

function overdueClient(rows, { notices = 0 } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("FROM public.borrow_requests request\n")) return { rowCount: rows.length, rows };
      if (sql.includes("INSERT INTO public.notifications")) return { rowCount: notices, rows: [] };
      return { rowCount: 0, rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); },
  };
}
const overdueRow = (id, overrides = {}) => ({
  id: String(id), user_id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`, student_name: `Student ${id}`,
  return_date: "2026-08-27", overdue_detected_at: null, days_overdue: 2, notification_date: "2026-08-29", ...overrides,
});

test("creates daily student and staff overdue notices and audits first detection", async () => {
  const client = overdueClient([
    overdueRow(12),
    overdueRow(13, { user_id: null, student_name: null, days_overdue: 1 }),
    overdueRow(14, { overdue_detected_at: new Date("2026-08-28T00:00:00Z") }),
  ], { notices: 7 });

  const result = await processOverdueBorrowings({ connect: async () => client });
  assert.deepEqual(result, { processed: 3, notificationsCreated: 7, skipped: false });

  const notice = client.calls.find((call) => call.sql.includes("INSERT INTO public.notifications"));
  assert.deepEqual(notice.values[0], ["12", "13", "14"]);
  assert.deepEqual(notice.values[1], [overdueRow(12).user_id, null, overdueRow(14).user_id]);
  assert.equal(notice.values[2][0], "BR-012 is 2 days overdue. Please return all outstanding items.");
  assert.equal(notice.values[2][1], "BR-013 is 1 day overdue. Please return all outstanding items.");
  assert.equal(notice.values[3][1], "BR-013 for null is 1 day overdue.");
  assert.equal(notice.values[4], "2026-08-29");
  assert.match(notice.sql, /WHERE request\.user_id IS NOT NULL/);
  assert.match(notice.sql, /profile\.role = 'staff' AND profile\.department_id = borrowing\.department_id/);
  assert.match(notice.sql, /profile\.role = 'professor' AND profile\.user_id = borrowing\.assigned_professor_user_id/);
  assert.match(notice.sql, /ON CONFLICT \(notification_key\).*DO NOTHING/s);

  // Only requests seen for the first time get cases and audit rows (14 was detected before).
  const detection = client.calls.find((call) => call.sql.includes("INSERT INTO public.accountability_cases"));
  assert.deepEqual(detection.values[0], ["12", "13"]);
  assert.deepEqual(detection.values[1], [
    "BR-012 passed its required return date with items still outstanding.",
    "BR-013 passed its required return date with items still outstanding.",
  ]);
  assert.deepEqual(detection.values[2], ["2 day(s) overdue when first detected.", "1 day(s) overdue when first detected."]);
  assert.deepEqual(detection.values[3], ["2026-08-27", "2026-08-27"]);
  assert.deepEqual(detection.values[4], [2, 1]);
  assert.match(detection.sql, /INSERT INTO public\.audit_logs/);
  assert.match(detection.sql, /'borrowing_overdue_detected'/);
  assert.match(detection.sql, /'accountability_case_created'/);

  const update = client.calls.find((call) => call.sql.includes("UPDATE public.borrow_requests"));
  assert.deepEqual(update.values[0], ["12", "13", "14"]);
  assert.ok(client.calls.some((call) => call.sql === "COMMIT"));
  assert.ok(client.calls.some((call) => call.sql === "RELEASE"));
});

test("sends the same number of statements for 1 or 500 overdue requests", async () => {
  const counts = [];
  for (const n of [1, 500]) {
    const client = overdueClient(Array.from({ length: n }, (_, i) => overdueRow(i + 1)), { notices: n });
    await processOverdueBorrowings({ connect: async () => client });
    counts.push(client.calls.filter((call) => call.sql !== "RELEASE").length);
  }
  // BEGIN, lock, select, notices, cases + audit, update, COMMIT.
  assert.deepEqual(counts, [7, 7]);
});

test("skips the case statement when every overdue request was detected before", async () => {
  const client = overdueClient([overdueRow(5, { overdue_detected_at: new Date() })], { notices: 1 });
  await processOverdueBorrowings({ connect: async () => client });
  assert.equal(client.calls.some((call) => call.sql.includes("accountability_cases")), false);
  assert.equal(client.calls.filter((call) => call.sql !== "RELEASE").length, 6);
});

test("writes nothing when no request is overdue", async () => {
  const client = overdueClient([]);
  assert.deepEqual(await processOverdueBorrowings({ connect: async () => client }), { processed: 0, notificationsCreated: 0, skipped: false });
  assert.equal(client.calls.some((call) => /INSERT INTO|UPDATE public\./.test(call.sql)), false);
});

test("rolls back and releases the database client when processing fails", async () => {
  const calls = [];
  const expected = new Error("database unavailable");
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      if (sql.includes("FROM public.borrow_requests request")) throw expected;
      return { rows: [], rowCount: 0 };
    },
    release() { calls.push("RELEASE"); },
  };

  await assert.rejects(processOverdueBorrowings({ connect: async () => client }), expected);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(calls.includes("RELEASE"));
});

// Round 10 (2026-12-23): the lazy expiry asks first and opens the expiry transaction only when a
// request is due.
function expiryPool(due) {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql === EXPIRY_DUE_PROBE) return { rows: [{ due }] };
      if (sql.includes("pg_try_advisory_xact_lock")) return { rows: [{ acquired: true }] };
      return { rowCount: 0, rows: [] };
    },
    release() { calls.push("RELEASE"); },
  };
  return { calls, pool: { connect: async () => client } };
}

test("lazy expiry sends one statement and no transaction when nothing is due", async () => {
  const { calls, pool } = expiryPool(false);
  assert.deepEqual(await expireDueRequests(pool), { processed: 0, notificationsCreated: 0, skipped: false });
  assert.deepEqual(calls, [EXPIRY_DUE_PROBE, "RELEASE"]);
});

test("lazy expiry runs the expiry transaction when a request is due", async () => {
  const { calls, pool } = expiryPool(true);
  assert.deepEqual(await expireDueRequests(pool), { processed: 0, notificationsCreated: 0, skipped: false });
  assert.equal(calls[0], EXPIRY_DUE_PROBE);
  assert.equal(calls[1], "RELEASE", "the probe's connection is returned before the transaction takes one");
  assert.deepEqual([calls[2], calls.at(-2), calls.at(-1)], ["BEGIN", "COMMIT", "RELEASE"]);
});

test("lazy expiry returns the probe connection when the probe fails", async () => {
  const calls = [];
  const pool = { connect: async () => ({ async query() { throw new Error("probe failed"); }, release() { calls.push("RELEASE"); } }) };
  await assert.rejects(expireDueRequests(pool), /probe failed/);
  assert.deepEqual(calls, ["RELEASE"]);
});
