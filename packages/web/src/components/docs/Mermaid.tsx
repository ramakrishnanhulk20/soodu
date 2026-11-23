"use client";

import { Suspense, use, useId, useSyncExternalStore } from "react";

const cache = new Map<string, Promise<unknown>>();

function once<T>(key: string, make: () => Promise<T>): Promise<T> {
  const cached = cache.get(key);
  if (cached) return cached as Promise<T>;
  const promise = make();
  cache.set(key, promise);
  return promise;
}

// The island's colours, so a diagram reads as part of the page instead of a pasted picture.
const THEME = {
  background: "#160f24",
  primaryColor: "#241a38",
  primaryTextColor: "#fff3e3",
  primaryBorderColor: "#3a2c55",
  secondaryColor: "#2b2042",
  secondaryTextColor: "#fff3e3",
  secondaryBorderColor: "#3a2c55",
  tertiaryColor: "#1c132d",
  tertiaryTextColor: "#fff3e3",
  tertiaryBorderColor: "#3a2c55",
  lineColor: "#b9a8d6",
  textColor: "#fff3e3",
  mainBkg: "#241a38",
  nodeBorder: "#3a2c55",
  clusterBkg: "#1c132d",
  clusterBorder: "#3a2c55",
  titleColor: "#ffc94d",
  edgeLabelBackground: "#160f24",
  actorBkg: "#241a38",
  actorBorder: "#3a2c55",
  actorTextColor: "#fff3e3",
  actorLineColor: "#3a2c55",
  signalColor: "#b9a8d6",
  signalTextColor: "#fff3e3",
  labelBoxBkgColor: "#241a38",
  labelBoxBorderColor: "#3a2c55",
  labelTextColor: "#ffc94d",
  loopTextColor: "#ffc94d",
  noteBkgColor: "#2b2042",
  noteTextColor: "#fff3e3",
  noteBorderColor: "#ffc94d",
  activationBkgColor: "#3a2c55",
  activationBorderColor: "#b9a8d6",
  sequenceNumberColor: "#160f24",
  fontSize: "15px",
} as const;

function Chart({ chart }: { chart: string }) {
  const id = useId();
  const { default: mermaid } = use(once("mermaid", () => import("mermaid")));
  mermaid.initialize({
    startOnLoad: false,
    // The charts are our own fixed text, never a visitor's, and "strict" keeps scripts and links out of the SVG anyway.
    securityLevel: "strict",
    fontFamily: "inherit",
    theme: "base",
    themeVariables: THEME,
  });
  const { svg } = use(once(chart, () => mermaid.render(`m${id.replace(/[^a-zA-Z0-9]/g, "")}`, chart.replaceAll("\\n", "\n"))));
  return <div className="docs-mermaid" role="img" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** A Mermaid diagram, drawn in the browser. Nothing is drawn on the server, so the page's HTML carries no SVG. */
export function Mermaid({ chart }: { chart: string }) {
  const isClient = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  if (!isClient) return null;
  return (
    <Suspense fallback={<div className="docs-mermaid docs-mermaid-wait" aria-hidden />}>
      <Chart chart={chart} />
    </Suspense>
  );
}
