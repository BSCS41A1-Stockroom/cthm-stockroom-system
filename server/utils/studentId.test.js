"use strict";
const test = require("node:test"); const assert = require("node:assert/strict");
const { isPlaceholderStudentId, requireStudentId, studentIdError } = require("./studentId");

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

test("an email, an account id or nothing is not a student ID", () => {
  for (const value of ["ana@example.edu", ACCOUNT_ID, "", "  ", null]) {
    assert.equal(isPlaceholderStudentId(value), true, String(value));
    assert.ok(studentIdError(value), String(value));
  }
  for (const value of ["2021-00123", "2026-1", " 2024-0001 ", "S000005"]) {
    assert.equal(isPlaceholderStudentId(value), false, value);
    assert.equal(studentIdError(value), null, value);
  }
  for (const value of ["abc", "12", "-2021", "2021 00123", "1".repeat(31)]) assert.ok(studentIdError(value), value);
});

test("borrowing is refused until the student has a real ID", () => {
  const run = (user) => {
    const out = { passed: false };
    const res = { status(code) { out.code = code; return this; }, json(body) { out.error = body.error; } };
    requireStudentId({ user }, res, () => { out.passed = true; });
    return out;
  };
  assert.deepEqual(run({ role: "student", student_id: "ana@example.edu" }), { passed: false, code: 409, error: "STUDENT_ID_REQUIRED" });
  assert.deepEqual(run({ role: "student", student_id: "2021-00123" }), { passed: true });
});
