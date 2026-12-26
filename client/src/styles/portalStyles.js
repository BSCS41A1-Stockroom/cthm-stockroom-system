import { createElement, useEffect, useState } from "react";
import { loadPage } from "../routes/lazyPage";

// The built site has one stylesheet per account type; scripts/portalStyles.js makes them and lists
// them here. In development there is no list, and every style is already on the page.
const files = () => window.portalStyles;
const fileFor = (role) => files()?.[{ student: "student", professor: "professor" }[role] ?? "admin"];
const currentLink = () => document.querySelector("link[data-portal-styles]");
const isOpen = (role) => !files() || currentLink()?.getAttribute("href") === fileFor(role);

function openStyles(role) {
  return new Promise((resolve, reject) => {
    const previous = currentLink();
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.crossOrigin = "";
    link.href = fileFor(role);
    // The new file holds everything the old one had, so the old one is only removed once the new one works.
    link.onload = () => { previous?.remove(); link.dataset.portalStyles = ""; resolve({ default: null }); };
    link.onerror = () => { link.remove(); reject(new Error("The styles could not be loaded.")); };
    document.head.append(link);
  });
}

// Downloads an account type's styles ahead of time, without using them yet.
export const stylesAhead = (role) => ({
  preload: async () => {
    if (!isOpen(role)) await (await fetch(fileFor(role), { priority: "low" })).text();
  },
});

// Shows its content once the styles for this account type are in use.
export function PortalStyles({ role, children }) {
  const [problem, setProblem] = useState(null);
  const [, refresh] = useState(0);
  const open = isOpen(role);

  useEffect(() => {
    if (open) return undefined;
    let mounted = true;
    loadPage(() => openStyles(role)).then((result) => {
      if (!mounted) return;
      setProblem(() => result.default);
      refresh((count) => count + 1);
    });
    return () => { mounted = false; };
  }, [open, role]);

  if (open) return children;
  if (problem) return createElement(problem);
  return createElement("div", { className: "auth-state", role: "status" }, "Loading...");
}
