"use strict";
// Round 14: the release's and the return's calendar statements send the values the original pairs
// sent (benchmarks/receiptTailBaseline.js), in one statement each.
const test = require("node:test");
const assert = require("node:assert/strict");
const { RELEASE_CALENDAR, RETURN_CALENDAR, releaseCalendar, returnCalendar } = require("./borrowingCalendar");
const { originalReleaseCalendar, originalReturnCalendar } = require("../benchmarks/receiptTailBaseline");

const recorder = () => { const calls = []; return { calls, client: { async query(sql, params) { calls.push({ sql, params }); return { rowCount: 1, rows: [] }; } } }; };
const release = { requestId: "42", request: { student_name: "Bea Santos", return_date: new Date("2027-01-15T00:00:00Z") },
  itemsResult: { rows: [{ inventory_id: "3", quantity: 2 }, { inventory_id: "7", quantity: 1 }] } };

test("a release: one upsert with the borrowing row's values, then the deadline's", async () => {
  const now = recorder(); const before = recorder();
  await releaseCalendar(now.client, release);
  await originalReleaseCalendar(before.client, release);
  assert.equal(now.calls.length, 1);
  assert.equal(before.calls.length, 2);
  assert.equal(now.calls[0].sql, RELEASE_CALENDAR);
  const [borrowing, deadline] = before.calls.map((c) => c.params);
  assert.equal(deadline[3], borrowing[2], "both rows belong to the request");
  assert.deepEqual(now.calls[0].params, [...borrowing, ...deadline.slice(0, 3)]);
  assert.match(now.calls[0].params[1], /item #3 × 2; item #7 × 1\. Return due 2027-01-15\./);
});

test("a release whose return date is text (not a Date) keeps the original's description", async () => {
  const now = recorder(); const before = recorder();
  const textDate = { ...release, request: { ...release.request, return_date: "2027-01-15" } };
  await releaseCalendar(now.client, textDate);
  await originalReleaseCalendar(before.client, textDate);
  assert.equal(now.calls[0].params[1], before.calls[0].params[1]);
});

for (const complete of [true, false]) {
  test(`a ${complete ? "complete" : "partial"} return: the event's values and the completion flag in one statement`, async () => {
    const done = { requestId: "42", complete, returnedUnits: 3, returnedItems: "item #3: 2 good, 0 damaged, 0 missing; item #7: 1 good, 0 damaged, 0 missing" };
    const now = recorder(); const before = recorder();
    await returnCalendar(now.client, { ...done, returnId: "9" });
    await originalReturnCalendar(before.client, { ...done, returnResult: { rows: [{ id: "9" }] } });
    assert.equal(now.calls.length, 1);
    assert.equal(before.calls.length, complete ? 2 : 1);
    assert.equal(now.calls[0].sql, RETURN_CALENDAR);
    assert.deepEqual(now.calls[0].params, [...before.calls[0].params, complete]);
    if (complete) assert.deepEqual(before.calls[1].params, ["42"]);
  });
}
