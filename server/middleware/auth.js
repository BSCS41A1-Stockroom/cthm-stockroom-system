"use strict";

const { createClient } = require("@supabase/supabase-js");
const pool = require("../config/db");

let authClient;

function getAuthClient() {
  if (authClient) return authClient;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY are required for authentication.");
  }

  authClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return authClient;
}

function bearerToken(header) {
  const match = /^Bearer\s+(.+)$/i.exec(String(header ?? "").trim());
  return match?.[1] ?? null;
}

function invalidToken(res) {
  return res.status(401).json({ error: "INVALID_ACCESS_TOKEN", message: "Your session is invalid or has expired." });
}

function admit(req, res, next, account, profile) {
  if (!profile) {
    return res.status(403).json({ error: "PROFILE_REQUIRED", message: "Your account profile has not been configured." });
  }
  if (profile.is_active === false) {
    return res.status(403).json({ error: "ACCOUNT_DISABLED", message: "Your account has been deactivated. Contact an administrator." });
  }
  req.user = Object.freeze({ id: account.id, email: account.email, ...profile });
  return next();
}

// One question answers everything Supabase's own check does: the session still exists (signing out
// deletes it), and the account is not deleted or banned. The profile comes with it.
const SIGNED_IN_PROFILE = `SELECT account.email AS account_email, profile.user_id, profile.role, profile.full_name,
        profile.student_id, profile.department_id, profile.is_active
   FROM auth.sessions session
   JOIN auth.users account ON account.id = session.user_id
   LEFT JOIN public.profiles profile ON profile.user_id = account.id
  WHERE session.id = $1 AND session.user_id = $2
    AND (session.not_after IS NULL OR session.not_after > now())
    AND account.deleted_at IS NULL
    AND (account.banned_until IS NULL OR account.banned_until <= now())`;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// No permission, no such table or schema: this database cannot answer, so ask Supabase instead.
const CANNOT_READ_SESSIONS = new Set(["42501", "42P01", "3F000", "42703"]);

// Checks the token's signature here with the project's public key instead of asking Supabase over the
// network. Returns null when that is not possible (old signing method, keys not reachable).
async function readSignedToken(verifier, token) {
  if (typeof verifier.auth.getClaims !== "function") return null;
  let header;
  try { header = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")); } catch { return null; }
  if (!header?.kid || !/^(ES|RS)256$/.test(String(header.alg))) return null;

  const { data, error } = await verifier.auth.getClaims(token);
  if (error) return Number(error.status) === 0 || Number(error.status) >= 500 || error.name === "AuthRetryableFetchError" ? null : { invalid: true };
  const claims = data?.claims;
  if (claims?.role !== "authenticated" || !UUID.test(String(claims.sub)) || !UUID.test(String(claims.session_id))) return { invalid: true };
  return { userId: claims.sub, sessionId: claims.session_id };
}

function createAuthenticate({ client = null, databasePool = pool } = {}) {
  return async function authenticate(req, res, next) {
    const token = bearerToken(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ error: "AUTHENTICATION_REQUIRED", message: "Please sign in to continue." });
    }

    try {
      const verifier = client ?? getAuthClient();
      const signed = await readSignedToken(verifier, token).catch(() => null);
      if (signed?.invalid) return invalidToken(res);
      if (signed) {
        const result = await databasePool.query(SIGNED_IN_PROFILE, [signed.sessionId, signed.userId])
          .catch((error) => { if (CANNOT_READ_SESSIONS.has(error.code)) return null; throw error; });
        if (result) {
          if (!result.rows[0]) return invalidToken(res);
          const { account_email: email, ...profile } = result.rows[0];
          return admit(req, res, next, { id: signed.userId, email }, profile.user_id ? profile : null);
        }
      }

      const { data, error } = await verifier.auth.getUser(token);
      if (error && (Number(error.status) >= 500
        || error.name === "AuthRetryableFetchError"
        || /fetch|network|timeout|temporar|unavailable/i.test(String(error.message ?? "")))) {
        return res.status(503).json({
          error: "AUTH_PROVIDER_UNAVAILABLE",
          message: "Authentication is temporarily unavailable. Please retry shortly.",
        });
      }
      if (error || !data?.user) {
        return invalidToken(res);
      }

      const profileResult = await databasePool.query(
        `SELECT user_id, role, full_name, student_id, department_id, is_active
           FROM public.profiles
          WHERE user_id = $1`,
        [data.user.id]
      );
      return admit(req, res, next, data.user, profileResult.rows[0] ?? null);
    } catch (error) {
      return next(error);
    }
  };
}

function requireRoles(...roles) {
  const allowed = new Set(roles);
  return function authorize(req, res, next) {
    if (!req.user || !allowed.has(req.user.role)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "You do not have permission to perform this action." });
    }
    return next();
  };
}

module.exports = {
  authenticate: createAuthenticate(),
  bearerToken,
  createAuthenticate,
  requireRoles,
  SIGNED_IN_PROFILE,
};
