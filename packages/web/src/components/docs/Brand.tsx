"use client";

import type { AnchorHTMLAttributes, ReactNode } from "react";
import { Mark } from "@/components/hero/Mark";

/** The sidebar's title: the mark, the name and a "Docs" tag, leading back to the landing page. */
export function Brand(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a {...props} href="/" className={`docs-brand ${props.className ?? ""}`}>
      <Mark size={20} />
      <span className="face-display">Soodu</span>
      <span className="docs-brand-tag">Docs</span>
    </a>
  );
}

/** A sidebar link to one of the product's own screens. */
export function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="docs-out" href={href}>
      {children}
    </a>
  );
}
