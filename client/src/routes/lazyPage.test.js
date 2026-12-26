import assert from "node:assert/strict";
import test from "node:test";
import { loadPage } from "./lazyPage.js";

const missing = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));
function browser({ online = true, blocked = false, saved = null, time = 1_000_000 } = {}) {
  const store = new Map(saved === null ? [] : [["page-reload-at", String(saved)]]);
  const seen = { reloads: 0 };
  return { seen, options: {
    storage: () => {
      if (blocked) throw new Error("storage blocked");
      return { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
    },
    reload: () => { seen.reloads += 1; }, online: () => online, now: () => time,
  } };
}
const outcome = (promise) => Promise.race([promise, new Promise((done) => setTimeout(done, 20, "waiting"))]);

test("a page that loads is passed through", async () => {
  const page = { default: () => null };
  assert.equal(await loadPage(async () => page, browser().options), page);
});

test("a missing page file reloads the site once", async () => {
  const { seen, options } = browser();
  assert.equal(await outcome(loadPage(missing, options)), "waiting");
  assert.equal(seen.reloads, 1);
  const again = await outcome(loadPage(missing, options));
  assert.equal(typeof again.default, "function");
  assert.equal(seen.reloads, 1);
});

test("a later new version can reload again", async () => {
  const { seen, options } = browser({ saved: 1_000_000 - 61_000 });
  assert.equal(await outcome(loadPage(missing, options)), "waiting");
  assert.equal(seen.reloads, 1);
});

test("offline or with storage blocked it shows the message and never reloads", async () => {
  for (const setup of [{ online: false }, { blocked: true }]) {
    const { seen, options } = browser(setup);
    assert.equal(typeof (await outcome(loadPage(missing, options))).default, "function");
    assert.equal(seen.reloads, 0);
  }
});
