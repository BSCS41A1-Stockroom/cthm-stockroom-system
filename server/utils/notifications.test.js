"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { NOTIFY_ALL, notificationValues, notifyAll, notifyUser } = require("./notifications");

test("normalizes notification entity IDs", () => {
  assert.deepEqual(notificationValues({ type: "approved", title: "Approved", message: "Ready", entityId: 12 }),
    ["approved", "Approved", "Ready", null, null, "12"]);
});
test("does not create a notification without a recipient", async () => {
  let called = false;
  await notifyUser({ query: async () => { called = true; } }, null, { type: "x", title: "X", message: "X" });
  assert.equal(called, false);
});

// Round 10 (2026-12-23): several notices of one action in one statement.
const recorder = () => { const calls = []; return { calls, client: { async query(sql, values) { calls.push({ sql, values }); return { rowCount: 0, rows: [] }; } } }; };
const entry = (type) => ({ type, title: type.toUpperCase(), message: `${type} message`, relatedPath: "/p", entityType: "borrowing_request", entityId: 5 });

test("sends several notices in one statement, in order, with each target", async () => {
  const { calls, client } = recorder();
  await notifyAll(client, [
    { to: { roles: ["admin"] }, entry: entry("a") },
    { to: { departmentId: 3, role: "staff" }, entry: entry("b") },
    { to: { user: "11111111-1111-1111-1111-111111111111" }, entry: { type: "c", title: "C", message: "c" } },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sql, NOTIFY_ALL);
  assert.deepEqual(JSON.parse(calls[0].values[0]), [
    { kind: "roles", roles: ["admin"], type: "a", title: "A", message: "a message", relatedPath: "/p", entityType: "borrowing_request", entityId: "5" },
    { kind: "department", departmentId: "3", role: "staff", type: "b", title: "B", message: "b message", relatedPath: "/p", entityType: "borrowing_request", entityId: "5" },
    { kind: "user", user: "11111111-1111-1111-1111-111111111111", type: "c", title: "C", message: "c", relatedPath: null, entityType: null, entityId: null },
  ]);
});

test("skips notices without a target and keeps the original statement for one notice", async () => {
  const { calls, client } = recorder();
  await notifyAll(client, [
    { to: { user: null }, entry: {} }, { to: { roles: [] }, entry: entry("x") }, { to: { departmentId: null, role: "staff" }, entry: entry("x") },
    { to: { user: "u-1" }, entry: entry("only") },
  ]);
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0].sql, NOTIFY_ALL);
  assert.match(calls[0].sql, /VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7\)/);
  assert.deepEqual(calls[0].values, ["u-1", "only", "ONLY", "only message", "/p", "borrowing_request", "5"]);
  const none = recorder();
  await notifyAll(none.client, [{ to: { user: undefined }, entry: entry("x") }]);
  await notifyAll(none.client, []);
  assert.equal(none.calls.length, 0);
});

test("rejects an invalid notice before sending anything", async () => {
  const { calls, client } = recorder();
  await assert.rejects(notifyAll(client, [{ to: { user: "u-1" }, entry: entry("a") }, { to: { roles: ["admin"] }, entry: { type: "b", message: "b" } }]),
    { name: "TypeError", message: "Notification type, title, and message are required." });
  assert.equal(calls.length, 0);
});
