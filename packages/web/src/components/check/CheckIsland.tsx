"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { SceneLoader } from "@/components/hero/SceneLoader";
import type { Layout } from "@/components/island/constants";
import type { FrameBus } from "@/lib/frameBus";
import { useCanvasTurn } from "@/lib/useCanvasTurn";
import type { CheckClock } from "./clock";
import { Invalidate } from "./Invalidate";

interface CheckIslandProps {
  bus: FrameBus;
  clock: CheckClock;
  layout: Layout;
  reduced: boolean;
  label: string;
  /** Changes whenever the island gets a new plan. */
  signal: unknown;
  ended: boolean;
  onReplay: () => void;
  /** Extra things in the scene, such as the peek page's lock. */
  children?: ReactNode;
}

export function CheckIsland({ bus, clock, layout, reduced, label, signal, ended, onReplay, children }: CheckIslandProps) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useCanvasTurn("check", ref, true);
  const [tabVisible, setTabVisible] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const onVisibility = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    setReady(false);
  }, [layout]);

  const onReady = useCallback(() => setReady(true), []);
  const onDrag = useCallback(() => {}, []);

  return (
    <div ref={ref} className="ck-island" data-ready={ready ? "yes" : "no"}>
      <div className="ck-stage" aria-hidden />
      <div className="ck-canvas" role="img" aria-label={label}>
        <SceneLoader
          key={layout}
          bus={bus}
          clock={clock}
          layout={layout}
          frame={null}
          reduced={reduced}
          active={inView && tabVisible}
          onReady={onReady}
          onDrag={onDrag}
        >
          <Invalidate signal={signal} />
          {children}
        </SceneLoader>
      </div>
      {ended && !reduced && (
        <button type="button" className="btn btn-small btn-ghost ck-replay" onClick={onReplay}>
          Replay
        </button>
      )}
    </div>
  );
}
