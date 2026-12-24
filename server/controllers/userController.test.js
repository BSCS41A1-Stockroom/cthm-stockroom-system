"use strict";
const test = require("node:test"); const assert = require("node:assert/strict");
const { cleanEnvironmentValue, invitationRedirectUrl, normalizeUser, serviceRoleKey, syncProfessorSections, userErrors } = require("./userController");

function unsignedKey(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role })}.signature`;
}

test("sends invitations to the password setup page", () => {
  assert.equal(invitationRedirectUrl("https://stockroom.example.com"), "https://stockroom.example.com/set-password");
  assert.equal(invitationRedirectUrl("http://localhost:5173"), "http://localhost:5173/set-password");
});

test("does not send invitations to an unconfigured or insecure redirect", () => {
  assert.throws(() => invitationRedirectUrl(""), /CLIENT_URL is required/);
  assert.throws(() => invitationRedirectUrl("http://stockroom.example.com"), /HTTPS/);
});
test("normalizes managed users and enforces role-specific identity", () => {
  const student = normalizeUser({ email: " STUDENT@EXAMPLE.COM ", full_name: " Student One ", role: "student", student_id: " 2026-1 ", departmentId: 2, sectionId: 3 });
  assert.equal(student.email, "student@example.com"); assert.deepEqual(userErrors(student, true), []);
  assert.equal(userErrors(normalizeUser({ fullName: "Student", role: "student", studentId: "2026-1" })).some((error) => error.includes("department")), true);
  assert.equal(userErrors(normalizeUser({ fullName: "Student", role: "student", studentId: "2026-1", departmentId: 2 })).some((error) => error.includes("section")), true);
  assert.equal(userErrors(normalizeUser({ fullName: "Professor", role: "professor", departmentId: 2, sectionIds: [3, 4], academicYear: "2026-2027", term: "First Semester" })).length, 0);
  assert.equal(userErrors(normalizeUser({ fullName: "Professor", role: "professor", departmentId: 2, academicYear: "2026-2027", term: "First Semester" })).some((error) => error.includes("handled section")), true);
  assert.equal(userErrors(normalizeUser({ fullName: "Professor", role: "professor", departmentId: 2, sectionIds: [3], academicYear: "2026-2028", term: "First Semester" })).some((error) => error.includes("consecutive years")), true);
  assert.equal(userErrors(normalizeUser({ fullName: "Professor", role: "professor", departmentId: 2, sectionIds: [3], academicYear: "2026-2027", term: "Third Semester" })).some((error) => error.includes("valid academic term")), true);
  assert.equal(userErrors(normalizeUser({ fullName: "Professor", role: "professor" })).some((error) => error.includes("department")), true);
  assert.equal(userErrors(normalizeUser({ fullName: "Department Head", role: "department_head", departmentId: 2 })).length, 0);
  assert.equal(userErrors(normalizeUser({ fullName: "Department Head", role: "department_head" })).some((error) => error.includes("department")), true);
  assert.equal(userErrors(normalizeUser({ fullName: "Student", role: "student" })).some((error) => error.includes("student ID")), true);
});

test("deactivating a Professor deactivates teaching assignments without recreating them", async () => {
  const calls = [];
  const database = { query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 1 }; } };
  await syncProfessorSections(database, "professor-id", {
    role: "professor",
    isActive: false,
    sectionIds: [3],
    academicYear: "2026-2027",
    term: "First Semester",
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /SET is_active = false/);
});

test("cleans copied environment formatting and accepts only server admin keys", () => {
  const key = unsignedKey("service_role");
  assert.equal(cleanEnvironmentValue(`  "${key.slice(0, 20)} \n ${key.slice(20)}"  `), key);
  assert.equal(serviceRoleKey(` ${key.slice(0, 15)} \n${key.slice(15)} `), key);
  assert.equal(serviceRoleKey(unsignedKey("anon")), null);
  assert.equal(serviceRoleKey("Bearer " + key), null);
  assert.equal(serviceRoleKey("sb_secret_example-admin-key"), "sb_secret_example-admin-key");
});

test("a new Student account cannot use an email as the student ID", () => {
  const user = normalizeUser({ email: "a@example.com", fullName: "Student", role: "student", studentId: "a@example.com", departmentId: 2, sectionId: 3 });
  assert.deepEqual(userErrors(user, true), ["Enter the student ID number, not an email address."]);
});
