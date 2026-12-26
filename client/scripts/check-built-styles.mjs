import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const output = join(process.cwd(), "dist");
const assets = join(output, "assets");
const cssFiles = readdirSync(assets).filter((file) => file.endsWith(".css"));

const html = readFileSync(join(output, "index.html"), "utf8");

// What each account type cannot do without. The page shell must never arrive unstyled.
const REQUIRED = {
  public: ["login-card", "auth-state"],
  student: ["layout", "sidebar", "topbar", "login-card", "auth-state"],
  professor: ["layout", "sidebar", "topbar", "login-card", "auth-state"],
  admin: ["layout", "sidebar", "topbar", "admin-layout", "login-card", "auth-state"],
};

if (cssFiles.length !== Object.keys(REQUIRED).length) {
  throw new Error(`Expected one stylesheet per account type; found ${cssFiles.join(", ") || "none"}.`);
}

for (const [portal, selectors] of Object.entries(REQUIRED)) {
  const file = cssFiles.find((name) => name.startsWith(`${portal}-`));
  if (!file || !html.includes(`/assets/${file}`)) throw new Error(`index.html does not offer the ${portal} styles.`);
  const css = readFileSync(join(assets, file), "utf8");
  for (const selector of selectors) {
    if (!new RegExp(`\\.${selector}\\s*[,{]`).test(css)) throw new Error(`The ${portal} styles are missing .${selector}.`);
  }
}

console.log("Verified the styles of every account type in the production build.");
