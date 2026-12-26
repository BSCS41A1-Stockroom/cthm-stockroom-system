import assert from "node:assert/strict";
import test from "node:test";
import { forgetProfile, recallProfile, rememberProfile, sameProfile } from "./rememberedProfile.js";

const store = () => { const map = new Map(); return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) }; };
const ana = { user_id: "a", role: "student", full_name: "Ana", student_id: "2021-00123", department_id: 1, is_active: true };

test("remembers an account for the same user only", () => {
  const s = store();
  rememberProfile({ ...ana, extra: "not kept" }, s);
  assert.deepEqual(recallProfile("a", s), ana);
  assert.equal(recallProfile("b", s), null);
  assert.equal(recallProfile(undefined, s), null);
});

test("a deactivated or missing account is forgotten", () => {
  const s = store();
  rememberProfile(ana, s); rememberProfile({ ...ana, is_active: false }, s);
  assert.equal(recallProfile("a", s), null);
  rememberProfile(ana, s); rememberProfile(null, s);
  assert.equal(recallProfile("a", s), null);
  rememberProfile(ana, s); forgetProfile(s);
  assert.equal(recallProfile("a", s), null);
});

test("damaged or blocked storage is treated as nothing saved", () => {
  const s = store(); s.setItem("lmo-account", "{broken");
  assert.equal(recallProfile("a", s), null);
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  assert.equal(recallProfile("a", blocked), null);
  assert.doesNotThrow(() => { rememberProfile(ana, blocked); forgetProfile(blocked); });
});

test("sees a changed role or department", () => {
  assert.equal(sameProfile(ana, { ...ana }), true);
  assert.equal(sameProfile(ana, { ...ana, role: "staff" }), false);
  assert.equal(sameProfile(ana, null), false);
});
