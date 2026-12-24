"use strict";
const test = require("node:test"); const assert = require("node:assert/strict");
const { createSignInWithStudentId } = require("./loginController");

function setup(options = {}) {
  const tried = [];
  let time = 0;
  const handler = createSignInWithStudentId({
    databasePool: { query: async (_sql, [id]) => ({ rows: id === "2021-00123" ? [{ email: "ana@example.edu" }] : [] }) },
    authClient: () => ({ auth: { signInWithPassword: async ({ email, password }) => {
      tried.push(email);
      if (options.error) return { data: {}, error: options.error };
      return email === "ana@example.edu" && password === "right"
        ? { data: { session: { access_token: "a", refresh_token: "r" } } }
        : { data: {}, error: { status: 400, message: "Invalid login credentials" } };
    } } }),
    now: () => time,
  });
  const call = async (studentId, password) => {
    const out = { code: 200 };
    const res = { status(code) { out.code = code; return this; }, set() { return this; }, json(body) { out.body = body; } };
    await handler({ body: { studentId, password }, headers: {}, ip: "1.1.1.1" }, res, (error) => { throw error; });
    return out;
  };
  return { call, tried, advance: (ms) => { time += ms; } };
}

test("a school ID and the right password give a session, without the email", async () => {
  const { call } = setup();
  assert.deepEqual(await call(" 2021-00123 ", "right"), { code: 200, body: { accessToken: "a", refreshToken: "r" } });
});

test("an unknown ID looks exactly like a wrong password", async () => {
  const { call, tried } = setup();
  const wrong = await call("2021-00123", "nope");
  assert.equal(wrong.code, 401);
  assert.deepEqual(await call("9999-99999", "nope"), wrong);
  assert.equal(tried.length, 2);
});

test("emails, blanks and non-text values are refused before any lookup", async () => {
  const { call, tried } = setup();
  for (const [id, password] of [["ana@example.edu", "x"], ["", "x"], ["2021-00123", ""], [{ a: 1 }, "x"]]) {
    assert.equal((await call(id, password)).code, 422);
  }
  assert.equal(tried.length, 0);
});

test("ten failures pause that ID for 15 minutes", async () => {
  const { call, advance } = setup();
  for (let i = 0; i < 10; i += 1) assert.equal((await call("2021-00123", "nope")).code, 401);
  assert.equal((await call("2021-00123", "right")).code, 429);
  advance(15 * 60 * 1000);
  assert.equal((await call("2021-00123", "right")).code, 200);
});

test("a sign-in service outage is not reported as a wrong password", async () => {
  const { call } = setup({ error: { status: 500, message: "down" } });
  assert.equal((await call("2021-00123", "right")).code, 503);
});
