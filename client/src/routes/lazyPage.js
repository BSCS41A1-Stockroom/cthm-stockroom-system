import { createElement, useEffect, useState } from "react";

const RELOAD_KEY = "page-reload-at";
const RELOAD_GAP_MS = 60_000;

function PageLoadError() {
  return createElement("div", { className: "auth-state auth-error", role: "alert" },
    createElement("p", null, "This page could not load. Check your connection, then try again."),
    createElement("button", { type: "button", className: "ui-button", onClick: () => window.location.reload() }, "Try again"));
}

// After a new version goes live, a tab left open asks for page files that no longer exist.
// Reloading once fetches the new version; a second failure within a minute shows a message instead.
export async function loadPage(load, { storage = () => window.sessionStorage, reload = () => window.location.reload(), online = () => navigator.onLine, now = Date.now } = {}) {
  try {
    return await load();
  } catch {
    try {
      if (online() && now() - Number(storage().getItem(RELOAD_KEY) ?? 0) > RELOAD_GAP_MS) {
        storage().setItem(RELOAD_KEY, String(now()));
        reload();
        return await new Promise(() => {});
      }
    } catch { /* Storage is blocked: without it a reload could repeat forever. */ }
    return { default: PageLoadError };
  }
}

// React.lazy is not used here: after its placeholder shows, React holds the page back for up to 300 ms.
export function lazyPage(load) {
  let Loaded = null;
  const keep = (page) => { Loaded = page.default; };

  function Page(props) {
    const [, show] = useState(false);
    const waiting = Loaded === null;
    useEffect(() => {
      if (!waiting) return undefined;
      let mounted = true;
      loadPage(load).then(keep).then(() => { if (mounted) show(true); });
      return () => { mounted = false; };
    }, [waiting]);
    return Loaded
      ? createElement(Loaded, props)
      : createElement("div", { className: "auth-state", role: "status" }, "Loading...");
  }
  Page.preload = () => load().then(keep);
  return Page;
}

// Fetches pages one at a time once the browser is idle. Returns a function that stops it.
export function preloadPages(pages = []) {
  if (!pages.length || navigator.connection?.saveData) return undefined;
  let stopped = false;
  const run = async () => {
    for (const page of pages) {
      if (stopped) return;
      await page.preload().catch(() => {});
    }
  };
  const idle = window.requestIdleCallback;
  const handle = idle ? idle(run, { timeout: 5000 }) : setTimeout(run, 2000);
  return () => {
    stopped = true;
    if (idle) window.cancelIdleCallback(handle);
    else clearTimeout(handle);
  };
}
