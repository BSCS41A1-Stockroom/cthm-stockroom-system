"use strict";
// Migration 053 (round 5, 2026-12-22) must be live SELECT policies with each helper call
// wrapped in (select ...) and nothing else changed. The live text is the one stored in the
// benchmark support module, copied from pg_policies on the live database (read-only).
// profiles_read_self is deliberately not part of it (measured slower when wrapped).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { livePolicies, livePolicyStatements, proposedPolicies, policyStatements, policyMigrationFile } = require("../benchmarks/appQuerySupport");
const replaced = ["calendar_read_authenticated", "inventory_read_authenticated", "rooms_read_authenticated"];

const helpers = ["public.current_user_is_active()", "public.current_user_role()", "public.current_user_department_id()", "auth.uid()"];
const normalize = (sql) => sql.toLowerCase().replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();
const unwrap = (sql) => helpers.reduce((text, call) => text.split(`(select ${call})`).join(call), normalize(sql));

test("migration 053 is the live policies with only the helper calls wrapped", () => {
  const proposed = proposedPolicies();
  const live = livePolicyStatements();
  assert.deepEqual(proposed.map((sql) => /^create policy (\w+)/i.exec(sql)[1]), replaced);
  for (const sql of proposed) {
    const i = livePolicies.findIndex((p) => sql.startsWith(`create policy ${p.name} `));
    assert.equal(unwrap(sql), normalize(live[i]), livePolicies[i].name);
  }
});

test("the proposed state keeps every other live policy unchanged", () => {
  const live = livePolicyStatements();
  const after = policyStatements("proposed");
  assert.equal(after.length, livePolicies.length);
  for (const [i, policy] of livePolicies.entries()) {
    if (replaced.includes(policy.name)) assert.notEqual(after[i], live[i], policy.name);
    else assert.equal(after[i], live[i], policy.name);
  }
});

test("every helper call in migration 053 runs once per query (wrapped in a scalar subquery)", () => {
  for (const policy of proposedPolicies()) {
    const text = normalize(policy);
    for (const call of helpers) {
      const bare = text.split(`(select ${call})`).join("").includes(call);
      assert.equal(bare, false, `${call} not wrapped in: ${text.slice(0, 60)}`);
    }
  }
});

test("migration 053 only replaces those three SELECT policies, in one transaction", () => {
  const sql = fs.readFileSync(policyMigrationFile, "utf8").replace(/--.*$/gm, "");
  const statements = sql.split(";").map((s) => normalize(s)).filter(Boolean);
  assert.equal(statements[0], "begin");
  assert.equal(statements.at(-1), "commit");
  const body = statements.slice(1, -1);
  assert.equal(body.length, 2 * replaced.length);
  for (const [i, policy] of livePolicies.filter((p) => replaced.includes(p.name)).entries()) {
    assert.equal(body[2 * i], `drop policy if exists ${policy.name} on public.${policy.table}`);
    assert.match(body[2 * i + 1], new RegExp(`^create policy ${policy.name} on public\\.${policy.table} for select to authenticated using \\(`));
  }
});
