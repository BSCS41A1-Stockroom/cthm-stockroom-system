"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { AUDIT_WITH_NOTICES, auditWithNotices } = require("./actionRecord");
const { NOTIFY_ALL } = require("./notifications");

const recorder = () => { const calls = []; return { calls, client: { async query(sql, values) { calls.push({ sql, values }); return { rows: [] }; } } }; };
const actor = { id: "00000000-0000-4000-8000-000000000001", email: "s@example.test", full_name: "Student One", role: "student" };
const entry = (type) => ({ type, title: type.toUpperCase(), message: `${type} message`, relatedPath: "/p", entityType: "borrowing_request", entityId: 5 });

test("an audit entry and its notices go as one statement with the original values", async () => {
  const { calls, client } = recorder();
  await auditWithNotices(client, actor, { action: "borrowing_submitted", entityType: "borrowing_request", entityId: 7, newValues: { id: "7" } }, [
    { to: { user: "00000000-0000-4000-8000-000000000002" }, entry: entry("a") },
    { to: { user: null }, entry: entry("skipped") },
    { to: { roles: ["admin"] }, entry: entry("b") },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sql, AUDIT_WITH_NOTICES);
  assert.ok(calls[0].sql.endsWith(NOTIFY_ALL));
  const [notices, ...audit] = calls[0].values;
  assert.deepEqual(audit, [actor.id, actor.email, actor.full_name, "student", "borrowing_submitted", "borrowing_request", "7", null, "{\"id\":\"7\"}", "{}"]);
  assert.deepEqual(JSON.parse(notices).map((row) => row.type), ["a", "b"]);
});

test("no notices still writes the audit entry", async () => {
  const { calls, client } = recorder();
  await auditWithNotices(client, null, { action: "x", entityType: "y" }, [{ to: { roles: [] }, entry: entry("none") }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].values[0], "[]");
  assert.deepEqual(calls[0].values.slice(1, 5), [null, null, null, null]);
});

test("an incomplete audit entry or notice sends nothing", async () => {
  const { calls, client } = recorder();
  await assert.rejects(auditWithNotices(client, actor, { action: "x" }, []), TypeError);
  await assert.rejects(auditWithNotices(client, actor, { action: "x", entityType: "y" }, [{ to: { user: "u" }, entry: { type: "t" } }]), TypeError);
  await assert.rejects(auditWithNotices(null, actor, { action: "x", entityType: "y" }, []), TypeError);
  assert.equal(calls.length, 0);
});
