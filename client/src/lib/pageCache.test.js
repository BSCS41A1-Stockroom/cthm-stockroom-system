import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { clearPageCache, recall, setCacheOwner, startKeeping } from "./pageCache.js";

const PATH = "/api/borrowings";
const maria = { user_id: "maria", role: "student", department_id: 3 };
beforeEach(() => { setCacheOwner(null); clearPageCache(); });

test("a kept answer is returned until it is five minutes old", () => {
  startKeeping()(PATH, ["request"], 1000);
  assert.deepEqual(recall(PATH, 1000 + 299_999), ["request"]);
  assert.equal(recall(PATH, 1000 + 300_000), null);
  assert.equal(recall("/api/other", 1000), null);
});

test("an empty list counts as an answer", () => {
  startKeeping()(PATH, []);
  assert.deepEqual(recall(PATH), []);
});

test("an answer asked for before a save is not kept", () => {
  const keep = startKeeping();
  clearPageCache();
  keep(PATH, ["old"]);
  assert.equal(recall(PATH), null);
});

test("another account, role or department never sees the copy", () => {
  for (const next of [null, { ...maria, user_id: "ana" }, { ...maria, role: "staff" }, { ...maria, department_id: 4 }]) {
    setCacheOwner(maria);
    const late = startKeeping();
    late(PATH, ["maria's request"]);
    setCacheOwner(next);
    assert.equal(recall(PATH), null);
    late(PATH, ["maria's request"]);
    assert.equal(recall(PATH), null);
  }
});

test("checking the same account again keeps the copies", () => {
  setCacheOwner(maria);
  startKeeping()(PATH, ["request"]);
  setCacheOwner({ ...maria, full_name: "Maria S." });
  assert.deepEqual(recall(PATH), ["request"]);
});

test("the oldest copy is dropped when there are too many", () => {
  const keep = startKeeping();
  for (let index = 0; index <= 40; index += 1) keep(`/api/${index}`, index);
  assert.equal(recall("/api/0"), null);
  assert.equal(recall("/api/40"), 40);
});
