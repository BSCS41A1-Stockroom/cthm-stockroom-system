import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import postcss from "postcss";
import { PAGE_FILES } from "../src/routes/pageFiles.js";

// Code every visitor needs before an account is known.
const PUBLIC = ["main.jsx", "App.jsx", "routes/lazyPage.js", "auth/ProtectedRoute.jsx", "pages/Login.jsx", "pages/SetPassword.jsx", "pages/VerifyReceipt.jsx"];
const pagesUnder = (test) => Object.entries(PAGE_FILES).filter(([path]) => test(path)).map(([, page]) => `pages/${page}.jsx`);
const isAdmin = (path) => path.startsWith("/admin");
const isProfessor = (path) => /^\/(professor|authorize)/.test(path);
const PORTALS = {
  public: PUBLIC,
  student: [...PUBLIC, "layouts/StudentLayout.jsx", ...pagesUnder((path) => !isAdmin(path) && !isProfessor(path))],
  professor: [...PUBLIC, "layouts/ProfessorLayout.jsx", ...pagesUnder(isProfessor)],
  admin: [...PUBLIC, "layouts/AdminLayout.jsx", ...pagesUnder(isAdmin)],
};

// Every word in the code, plus the fixed part of names completed at run time, such as badge-${status}
// or ${name}-wrapper.
function namesIn(code) {
  return {
    words: new Set(code.match(/[A-Za-z_][\w-]*/g)),
    starts: [...new Set([...code.matchAll(/([A-Za-z][\w-]*-)(?=\$\{|["'`])/g)].map((match) => match[1]))],
    ends: [...new Set([...code.matchAll(/\}(-[A-Za-z][\w-]*)/g)].map((match) => match[1]))],
  };
}

// The part of a selector that must match: whatever is inside :not(), :is(), :where() or :has() is ignored.
function requiredPart(selector) {
  let result = "";
  let depth = 0;
  for (let index = 0; index < selector.length; index += 1) {
    if (!depth && /^:(not|is|where|has)\(/.test(selector.slice(index, index + 7))) {
      depth = 1;
      index = selector.indexOf("(", index);
    } else if (depth) {
      depth += { "(": 1, ")": -1 }[selector[index]] ?? 0;
    } else {
      result += selector[index];
    }
  }
  return result.replace(/\[[^\]]*\]/g, "");
}

export function classesNeeded(selector) {
  return [...requiredPart(selector).matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((match) => match[1]);
}

// Leaves out rules for screens this code never shows. One-word class names are always kept,
// because many of them (pending, overdue) come from data and not from the code.
export function stylesFor(css, code) {
  const { words, starts, ends } = namesIn(code);
  const known = (name) => !name.includes("-") || words.has(name) || starts.some((start) => name.startsWith(start)) || ends.some((end) => name.endsWith(end));
  const root = postcss.parse(css);
  root.walkRules((rule) => {
    if (/keyframes$/.test(rule.parent.name ?? "")) return;
    const kept = rule.selectors.filter((selector) => classesNeeded(selector).every(known));
    if (!kept.length) rule.remove();
    else if (kept.length < rule.selectors.length) rule.selectors = kept;
  });
  root.walkAtRules((rule) => { if (rule.nodes && !rule.nodes.length) rule.remove(); });
  return root.toString();
}

// Runs in the page before anything is drawn: picks the stylesheet for the account that was open last,
// or, when that is not known, for the address.
function linkStyles(files) {
  let portal = "public";
  try {
    if (Object.keys(localStorage).some((key) => /^sb-.*-auth-token$/.test(key))) {
      const role = JSON.parse(localStorage.getItem("lmo-account"))?.role;
      const path = location.pathname;
      if (role) portal = { student: "student", professor: "professor" }[role] || "admin";
      else if (/^\/admin/.test(path)) portal = "admin";
      else if (/^\/(professor|authorize)/.test(path)) portal = "professor";
      else if (!/^\/(login|set-password|verify-receipt)/.test(path)) portal = "student";
    }
  } catch { /* Storage is blocked: start with the public styles, the rest follow after sign-in. */ }
  window.portalStyles = files;
  // document.write, because a stylesheet added any other way does not hold back the first drawing of the page.
  document.write(`<link rel="stylesheet" crossorigin data-portal-styles href="${files[portal]}">`);
}

export function portalStyles() {
  let root;
  return {
    name: "portal-styles",
    apply: "build",
    // Pages must not ask for the combined stylesheet: it is replaced by the ones written below.
    config: () => ({ build: { modulePreload: { resolveDependencies: (_file, dependencies) => dependencies.filter((name) => !name.endsWith(".css")) } } }),
    configResolved(config) { root = config.root.replaceAll("\\", "/"); },
    writeBundle(options, bundle) {
      const sheets = Object.keys(bundle).filter((name) => name.endsWith(".css"));
      if (sheets.length !== 1) throw new Error(`Expected one stylesheet to split; found ${sheets.length}. Add the new page stylesheet to src/styles/pageStyles.js.`);
      const [sheet] = sheets;
      const css = readFileSync(join(options.dir, sheet), "utf8");

      // Follows the imports from the given files. Routes are left out: they lead to every page.
      const codeFrom = (files) => {
        const code = new Map();
        const visit = (id) => {
          if (code.has(id) || /\.css$|routes\/AppRoutes/.test(id.replaceAll("\\", "/"))) return;
          const info = this.getModuleInfo(id);
          if (!info) return;
          code.set(id, info.code ?? "");
          [...info.importedIds, ...info.dynamicallyImportedIds].forEach(visit);
        };
        for (const file of files) {
          const id = [...this.getModuleIds()].find((name) => name.replaceAll("\\", "/") === `${root}/src/${file}`);
          if (!id) throw new Error(`src/${file} is not part of the build. Update scripts/portalStyles.js.`);
          visit(id);
        }
        return [...code.values()].join("\n");
      };

      const names = {};
      for (const [portal, files] of Object.entries(PORTALS)) {
        const styles = stylesFor(css, codeFrom(files));
        const hash = createHash("sha256").update(styles).digest("base64url").slice(0, 8);
        names[portal] = `/assets/${portal}-${hash}.css`;
        writeFileSync(join(options.dir, "assets", basename(names[portal])), styles);
      }

      const page = join(options.dir, "index.html");
      const html = readFileSync(page, "utf8");
      const link = new RegExp(`<link rel="stylesheet"[^>]*href="/${sheet}"[^>]*>`);
      if (!link.test(html)) throw new Error("The stylesheet link was not found in index.html.");
      writeFileSync(page, html.replace(link, () => `<script>(${linkStyles})(${JSON.stringify(names)})</script>`));
      const user = Object.keys(bundle).find((name) => name.endsWith(".js") && bundle[name].code.includes(basename(sheet)));
      if (user) throw new Error(`${user} still asks for the combined stylesheet.`);
      rmSync(join(options.dir, sheet));
    },
  };
}
