import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { PAGE_FILES } from './src/routes/pageFiles.js'
import { portalStyles } from './scripts/portalStyles.js'

// Runs before the site's own code: a signed-in visitor's page starts downloading right away
// instead of after the main file has arrived, run, and read the account.
function startPage(files) {
  try {
    if (!Object.keys(localStorage).some((key) => /^sb-.*-auth-token$/.test(key))) return;
  } catch { return; }
  const path = location.pathname.replace(/\/+$/, "") || "/";
  for (const file of files[path] || files[path.replace(/[^/]+$/, "*")] || []) {
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.crossOrigin = "";
    link.href = file;
    document.head.append(link);
  }
}

function routeHints() {
  let origins = [];
  return {
    name: 'route-hints',
    apply: 'build',
    configResolved(config) {
      origins = [config.env.VITE_SUPABASE_URL, config.env.VITE_API_URL]
        .filter((url) => /^https:\/\//.test(url ?? "")).map((url) => new URL(url).origin);
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        const chunks = Object.values(bundle).filter((item) => item.type === 'chunk');
        const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
        const withImports = (chunk, found = new Set()) => {
          if (!chunk || found.has(chunk.fileName)) return found;
          found.add(chunk.fileName);
          chunk.imports.forEach((name) => withImports(byName.get(name), found));
          return found;
        };
        const already = withImports(chunks.find((chunk) => chunk.isEntry));
        const files = Object.fromEntries(Object.entries(PAGE_FILES).map(([path, page]) => {
          const chunk = chunks.find((item) => item.facadeModuleId?.replaceAll('\\', '/').endsWith(`/src/pages/${page}.jsx`));
          if (!chunk) throw new Error(`No page file for ${path}: src/pages/${page}.jsx. Update src/routes/pageFiles.js.`);
          return [path, [...withImports(chunk)].filter((name) => !already.has(name)).map((name) => `/${name}`)];
        }));
        return [
          ...[...new Set(origins)].map((href) => ({ tag: 'link', attrs: { rel: 'preconnect', href, crossorigin: '' }, injectTo: 'head-prepend' })),
          { tag: 'script', children: `(${startPage})(${JSON.stringify(files)})`, injectTo: 'head-prepend' },
        ];
      },
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), routeHints(), portalStyles()],
})
