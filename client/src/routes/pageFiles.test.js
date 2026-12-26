import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PAGE_FILES } from "./pageFiles.js";

test("the addresses and page files match the routes", () => {
  const source = readFileSync(new URL("./AppRoutes.jsx", import.meta.url), "utf8");
  const files = Object.fromEntries([...source.matchAll(/const (\w+) = lazyPage\(\(\) => import\("\.\.\/pages\/([^"]+)"\)\)/g)].map((m) => [m[1], m[2]]));
  const routes = Object.fromEntries([...source.matchAll(/<Route\s+path="([^"]+)"\s+element=\{<(\w+) \/>\}/g)]
    .filter((m) => files[m[2]]).map((m) => [m[1].replace(/:\w+$/, "*"), files[m[2]]]));
  // Pages open to signed-out visitors are not started early.
  for (const path of ["/set-password", "/verify-receipt", "/verify-receipt/*"]) delete routes[path];
  assert.deepEqual(PAGE_FILES, routes);
});
