"use strict";

const { createClient } = require("@supabase/supabase-js");
const pool = require("../config/db");

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const NO_ACCOUNT_EMAIL = "no-such-account@invalid.invalid";

// A new client per sign-in: a shared one would keep the last person's session in memory.
function newAuthClient() {
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: key } = process.env;
  if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY are required for authentication.");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

// Signs in with a school ID and password. The email behind an ID is never sent back, and an
// unknown ID gets the same answer as a wrong password.
function createSignInWithStudentId({ databasePool = pool, authClient = newAuthClient, now = Date.now } = {}) {
  // Per server instance, on top of Supabase's own sign-in limits.
  const failures = new Map();

  return async function signInWithStudentId(req, res, next) {
    const studentId = typeof req.body?.studentId === "string" ? req.body.studentId.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!studentId || studentId.length > 100 || studentId.includes("@") || !password || password.length > 200) {
      return res.status(422).json({ error: "INVALID_SIGN_IN", message: "Enter your school ID and password." });
    }

    const address = String(req.headers?.["x-forwarded-for"] ?? req.ip ?? "").split(",")[0].trim();
    const key = `${address}|${studentId}`;
    const time = now();
    for (const [name, entry] of failures) if (entry.until <= time) failures.delete(name);
    if ((failures.get(key)?.count ?? 0) >= MAX_FAILURES) {
      return res.status(429).json({ error: "TOO_MANY_ATTEMPTS", message: "Too many attempts. Wait 15 minutes, then try again." });
    }

    try {
      const account = await databasePool.query(
        `SELECT account.email
           FROM public.profiles profile
           JOIN auth.users account ON account.id = profile.user_id
          WHERE profile.role = 'student' AND lower(trim(profile.student_id)) = $1`,
        [studentId]
      );
      const { data, error } = await authClient().auth.signInWithPassword({
        email: account.rows[0]?.email || NO_ACCOUNT_EMAIL,
        password,
      });
      if (error || !data?.session) {
        const status = Number(error?.status ?? 0);
        if (status === 429) {
          return res.status(429).json({ error: "TOO_MANY_ATTEMPTS", message: "Too many attempts. Please wait a few minutes, then try again." });
        }
        if (error && (!status || status >= 500)) {
          return res.status(503).json({ error: "AUTH_PROVIDER_UNAVAILABLE", message: "Sign-in is temporarily unavailable. Please try again shortly." });
        }
        failures.set(key, { count: (failures.get(key)?.count ?? 0) + 1, until: time + WINDOW_MS });
        return res.status(401).json({ error: "INVALID_CREDENTIALS", message: "Incorrect school ID or password." });
      }
      failures.delete(key);
      res.set("Cache-Control", "no-store");
      return res.json({ accessToken: data.session.access_token, refreshToken: data.session.refresh_token });
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = { createSignInWithStudentId, signInWithStudentId: createSignInWithStudentId() };
