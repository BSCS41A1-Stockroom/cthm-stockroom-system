import test from "node:test";
import assert from "node:assert/strict";
import { needsStudentId, studentIdError } from "./studentId.js";

test("only students without a real ID are asked for one", () => {
  assert.equal(needsStudentId({ role: "student", student_id: "ana@example.edu" }), true);
  assert.equal(needsStudentId({ role: "student", student_id: "11111111-1111-4111-8111-111111111111" }), true);
  assert.equal(needsStudentId({ role: "student", student_id: "2021-00123" }), false);
  assert.equal(needsStudentId({ role: "professor", student_id: null }), false);
});

test("an email is refused as a student ID", () => {
  assert.match(studentIdError("ana@example.edu"), /not an email/);
  assert.ok(studentIdError("abc"));
  assert.equal(studentIdError(" 2021-00123 "), "");
});
