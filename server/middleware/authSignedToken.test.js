"use strict";
// The sign-in check with real ES256 tokens and the real Supabase client; only the network is replaced.
const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { createClient } = require("@supabase/supabase-js");
const { createAuthenticate } = require("./auth");

const USER = "11111111-1111-4111-8111-111111111111", SESSION = "22222222-2222-4222-8222-222222222222";
const profile = { account_email: "ana@example.edu", user_id: USER, role: "student", full_name: "Ana", student_id: "2021-00123", department_id: 1, is_active: true };
const b64 = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
let project = 0;

async function setup({ rows = [profile], databaseError = null, keysDown = false, supabaseAccepts = true } = {}) {
  const url = `https://project-${project += 1}.test`;
  const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await webcrypto.subtle.exportKey("jwk", pair.publicKey)), kid: "key-1", alg: "ES256", use: "sig" };
  const calls = { keys: 0, user: 0, queries: [] };
  const fetch = async (address) => {
    if (String(address).includes("jwks.json")) {
      calls.keys += 1;
      if (keysDown) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "Content-Type": "application/json" } });
    }
    calls.user += 1;
    if (!supabaseAccepts) return new Response(JSON.stringify({ code: 403, error_code: "bad_jwt", msg: "invalid JWT" }), { status: 403, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ id: USER, email: "ana@example.edu", aud: "authenticated" }), { headers: { "Content-Type": "application/json" } });
  };
  const client = createClient(url, "anon", { auth: { autoRefreshToken: false, persistSession: false }, global: { fetch } });
  const authenticate = createAuthenticate({ client, databasePool: { async query(sql, params) {
    calls.queries.push({ sql, params });
    if (databaseError && sql.includes("auth.sessions")) throw Object.assign(new Error("denied"), { code: databaseError });
    return { rows, rowCount: rows.length };
  } } });
  const token = async (claims = {}, header = {}, key = pair.privateKey) => {
    const body = `${b64({ alg: "ES256", typ: "JWT", kid: "key-1", ...header })}.${b64({ sub: USER, session_id: SESSION, role: "authenticated", aud: "authenticated", exp: now() + 3600, ...claims })}`;
    return `${body}.${Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(body))).toString("base64url")}`;
  };
  const send = async (value) => {
    const req = { headers: { authorization: `Bearer ${value}` } };
    const out = { status: 200, req, passed: false };
    const res = { status(code) { out.status = code; return this; }, json(body) { out.body = body; return this; } };
    await authenticate(req, res, (error) => { if (error) out.error = error; else out.passed = true; });
    return out;
  };
  return { calls, token, send };
}

test("a signed token needs one database question and no call to Supabase", async () => {
  const { calls, token, send } = await setup();
  const jwt = await token();
  for (let i = 0; i < 3; i += 1) assert.equal((await send(jwt)).passed, true);
  const { req } = await send(jwt);
  assert.deepEqual(req.user, { id: USER, email: "ana@example.edu", user_id: USER, role: "student", full_name: "Ana", student_id: "2021-00123", department_id: 1, is_active: true });
  assert.equal(calls.user, 0);
  assert.equal(calls.keys, 1);
  assert.equal(calls.queries.length, 4);
  assert.deepEqual(calls.queries[0].params, [SESSION, USER]);
});

test("forged, changed, expired and wrong-purpose tokens never reach the database", async () => {
  const { calls, token, send } = await setup({ supabaseAccepts: false });
  const stranger = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const good = await token();
  const [head, , signature] = good.split(".");
  const swapped = `${head}.${b64({ sub: "33333333-3333-4333-8333-333333333333", session_id: SESSION, role: "authenticated", exp: now() + 3600 })}.${signature}`;
  const bad = [await token({}, {}, stranger.privateKey), swapped, await token({ exp: now() - 5 }), await token({ role: "anon" }),
    await token({ role: "service_role" }), await token({ session_id: undefined }), await token({ sub: "x" }), await token({}, { kid: "other" })];
  for (const value of bad) {
    const result = await send(value);
    assert.equal(result.status, 401); assert.equal(result.passed, false);
  }
  assert.equal(calls.queries.length, 0);
});

test("a token without a signature is not trusted", async () => {
  const { calls, send } = await setup({ supabaseAccepts: false });
  const result = await send(`${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: USER, session_id: SESSION, role: "authenticated", exp: now() + 3600 })}.`);
  assert.equal(result.status, 401);
  assert.equal(calls.queries.length, 0);
});

test("signed out, no profile and deactivated get the same answers as before", async () => {
  for (const [rows, status, code] of [[[], 401, "INVALID_ACCESS_TOKEN"], [[{ ...profile, user_id: null, role: null }], 403, "PROFILE_REQUIRED"], [[{ ...profile, is_active: false }], 403, "ACCOUNT_DISABLED"]]) {
    const { token, send } = await setup({ rows });
    const result = await send(await token());
    assert.equal(result.status, status); assert.equal(result.body.error, code); assert.equal(result.passed, false);
  }
});

test("asks Supabase as before when the keys or the sessions cannot be read", async () => {
  for (const options of [{ keysDown: true }, { databaseError: "42501" }]) {
    const { calls, token, send } = await setup(options);
    assert.equal((await send(await token())).passed, true);
    assert.equal(calls.user, 1);
  }
});

test("a database failure is reported, not treated as signed out", async () => {
  const { calls, token, send } = await setup({ databaseError: "08006" });
  const result = await send(await token());
  assert.equal(result.error.code, "08006"); assert.equal(result.passed, false); assert.equal(calls.user, 0);
});
