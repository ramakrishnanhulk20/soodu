"use client";

import { useEffect, useRef } from "react";
import type { FrameBus } from "@/lib/frameBus";
import { counterAt, counterScaleAt } from "@/lib/timeline";

export function Counter({ bus }: { bus: FrameBus }) {
  const numberRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return bus.subscribe((frame) => {
      const node = numberRef.current;
      if (!node) return;
      const text = String(Math.round(counterAt(frame.plan, frame.t)));
      if (node.textContent !== text) node.textContent = text;
      const scale = frame.reduced ? 1 : counterScaleAt(frame.plan, frame.t);
      node.style.transform = scale === 1 ? "" : `scale(${scale.toFixed(3)})`;
    });
  }, [bus]);

  return (
    <div className="hud-card hud-counter">
      <div className="hud-label">SQUARES IT COULD STILL BE</div>
      <div ref={numberRef} className="hud-number face-display" aria-live="off">
        256
      </div>
    </div>
  );
}
