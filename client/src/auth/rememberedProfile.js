// The account details from the last visit, so a page can open without waiting for them.
// They only choose which page to draw: the server and the database rules check every read and write.
const KEY = "lmo-account";
const FIELDS = ["user_id", "role", "full_name", "student_id", "department_id", "is_active"];

export function sameProfile(a, b) {
  return Boolean(a && b) && FIELDS.every((field) => a[field] === b[field]);
}

export function recallProfile(userId, storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(KEY));
    return userId && saved?.user_id === userId && saved.role && saved.is_active !== false ? saved : null;
  } catch { return null; }
}

export function rememberProfile(profile, storage = globalThis.localStorage) {
  if (!profile || profile.is_active === false) { forgetProfile(storage); return; }
  try { storage.setItem(KEY, JSON.stringify(Object.fromEntries(FIELDS.map((field) => [field, profile[field] ?? null])))); }
  catch { /* Storage is full or blocked: the next visit waits for the account as before. */ }
}

export function forgetProfile(storage = globalThis.localStorage) {
  try { storage.removeItem(KEY); } catch { /* Storage is blocked: nothing was saved. */ }
}
