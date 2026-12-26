import assert from "node:assert/strict";
import test from "node:test";
import { classesNeeded, stylesFor } from "./portalStyles.js";

const css = `
:root{--gold:#b69b62}
.login-card{color:red}
.report-table td,.login-card td{padding:4px}
.status-badge.overdue{color:brown}
.badge-returned{color:blue}
.page-content:not(.report-page) .login-card{margin:0}
[class*="stat"] strong{font-weight:700}
@media (max-width:600px){.report-table{display:none}}
@media (max-width:600px){.login-card{width:100%}}
@keyframes spin{from{opacity:0}to{opacity:1}}`;
const code = 'x("login-card"); y(`status-badge ${status}`); z("page-content"); w(`badge-${status}`);';

test("rules for other screens are left out and the rest keeps its order", () => {
  const result = stylesFor(css, code);
  assert.ok(!result.includes("report-table"));
  assert.ok(result.indexOf(".login-card{color:red}") < result.indexOf(".login-card td"));
  assert.ok(result.includes("@media (max-width:600px){.login-card{width:100%}}"));
});

test("names completed at run time or coming from data are kept", () => {
  const result = stylesFor(css, code);
  for (const kept of [":root", ".status-badge.overdue", ".badge-returned", '[class*="stat"]', "@keyframes spin", ":not(.report-page)"]) {
    assert.ok(result.includes(kept), kept);
  }
});

test("only classes that must be present decide", () => {
  assert.deepEqual(classesNeeded(".a-b:is(.c-d, .e-f) > .g:not(.h-i)::before"), ["a-b", "g"]);
});
