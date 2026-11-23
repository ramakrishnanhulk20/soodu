"use client";

import { useEffect, useRef } from "react";
import { easeOutCubic } from "@/components/island/motion";
import { clamp01 } from "@/lib/ease";
import { STAGES } from "./copy";

const STOP_AT = 0.9;
const SNAP_MS = 150;
const LINE = "#3A2C55";
const GOLD = "#FFC94D";
const CORAL = "#FF6B3D";

/**
 * Remembers when each stage of the dig in flight began and ended, so every ring on screen shows the same
 * progress. The active arc fills over the stage's honest time but stops at 90% until the stage really ends.
 */
export class StageClock {
  private key = "";
  private stage = -1;
  private readonly started = [0, 0, 0, 0];
  private readonly ended = [Infinity, Infinity, Infinity, Infinity];
  private readonly endFill = [0, 0, 0, 0];

  /** stage is -1 while the ring is empty, and key names the dig so a new dig starts from nothing. */
  update(key: string, stage: number, now: number): void {
    if (key !== this.key) {
      this.key = key;
      this.stage = -1;
      this.started.fill(0);
      this.ended.fill(Infinity);
      // A ring that appears mid-dig shows the stages before it as already done.
      for (let i = 0; i < stage; i++) {
        this.ended[i] = -Infinity;
        this.endFill[i] = 1;
      }
    }
    if (stage !== this.stage) {
      for (let i = Math.max(this.stage, 0); i < stage; i++) {
        if (this.ended[i] !== Infinity) continue;
        this.endFill[i] = this.activeFill(i, now);
        this.ended[i] = now;
      }
      if (stage >= 0) this.started[stage] = now;
      this.stage = stage;
    }
  }

  clear(): void {
    this.key = "";
    this.stage = -1;
    this.ended.fill(Infinity);
  }

  /** How full arc i is, from 0 to 1, and whether it is the active one. */
  arc(i: number, now: number): { fill: number; active: boolean } {
    if (this.stage < 0 || i > this.stage) return { fill: 0, active: false };
    if (i < this.stage) {
      const snap = clamp01((now - this.ended[i]) / SNAP_MS);
      return { fill: this.endFill[i] + (1 - this.endFill[i]) * snap, active: false };
    }
    return { fill: this.activeFill(i, now), active: true };
  }

  private activeFill(i: number, now: number): number {
    return STOP_AT * easeOutCubic((now - this.started[i]) / (STAGES[i].seconds * 1000));
  }
}

/** Four arcs with gaps, one per stage: done arcs gold, the active arc coral, waiting arcs the line colour. */
export function StageRing({ clock, size }: { clock: StageClock; size: number }) {
  const fills = useRef<(SVGCircleElement | null)[]>([]);
  const stroke = Math.max(3, Math.round(size * 0.085));
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const gap = (6 * size) / 56;
  const arcLength = circumference / 4 - gap;
  const gapDegrees = (gap / radius) * (180 / Math.PI);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const now = performance.now();
      for (let i = 0; i < 4; i++) {
        const element = fills.current[i];
        if (!element) continue;
        const { fill, active } = clock.arc(i, now);
        element.setAttribute("stroke-dasharray", `${(arcLength * clamp01(fill)).toFixed(2)} ${circumference.toFixed(2)}`);
        element.setAttribute("stroke", active ? CORAL : GOLD);
        element.style.visibility = fill > 0.001 ? "visible" : "hidden";
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [clock, arcLength, circumference]);

  const centre = size / 2;
  return (
    <svg aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ display: "block", flex: "none" }}>
      {[0, 1, 2, 3].map((i) => {
        const rotate = -90 + i * 90 + gapDegrees / 2;
        return (
          <g key={i} transform={`rotate(${rotate} ${centre} ${centre})`}>
            <circle cx={centre} cy={centre} r={radius} fill="none" stroke={LINE} strokeWidth={stroke} strokeDasharray={`${arcLength} ${circumference}`} />
            <circle
              ref={(element) => {
                fills.current[i] = element;
              }}
              cx={centre}
              cy={centre}
              r={radius}
              fill="none"
              stroke={GOLD}
              strokeWidth={stroke}
              strokeDasharray={`0 ${circumference}`}
              style={{ visibility: "hidden" }}
            />
          </g>
        );
      })}
    </svg>
  );
}
