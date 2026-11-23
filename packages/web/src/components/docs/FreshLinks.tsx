"use client";

import { type ReactNode, useEffect, useRef } from "react";

/**
 * Makes every link from the docs to the rest of the site a full page load. The docs stylesheet changes default
 * colours, and a client-side move would carry it onto the landing page and the game's screens. Links between docs
 * pages keep their quick client-side move.
 */
export function FreshLinks({ children, className }: { children: ReactNode; className?: string }) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank") return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === "/docs" || url.pathname.startsWith("/docs/")) return;
      event.preventDefault();
      event.stopPropagation();
      window.location.assign(url.href);
    };
    // Capture, so this runs before the framework's own link handler.
    element.addEventListener("click", onClick, true);
    return () => element.removeEventListener("click", onClick, true);
  }, []);

  return (
    <div ref={root} className={className}>
      {children}
    </div>
  );
}
