"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Layout } from "@/components/island/constants";
import { FrameBus } from "@/lib/frameBus";
import { discreteAt, type HuntPlan } from "@/lib/timeline";
import { CheckClock } from "./clock";

const TIMER_MS = 100;

function layoutFor(width: number): Layout {
  if (width < 1024) return "mobile";
  if (width < 1280) return "laptop";
  return "desktop";
}

/**
 * The island beside a ledger: one plan played once on its own clock, and how many of its digs have landed, so the
 * ledger never shows a dig row ahead of the island. A hunt's check and a round's check both stand on this.
 */
export function useCheckStage(plan: HuntPlan | null, onClock?: (handles: { bus: FrameBus; clock: CheckClock }) => void) {
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [landed, setLanded] = useState(0);
  const [ended, setEnded] = useState(false);
  const landedRef = useRef(0);
  const bus = useMemo(() => new FrameBus(), []);
  const clock = useMemo(() => (reduced === null ? null : new CheckClock(reduced)), [reduced]);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    let current: Layout | null = null;
    const onResize = () => {
      const next = layoutFor(window.innerWidth);
      if (next === current) return;
      current = next;
      setLayout(next);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // A new plan starts the clock over; no plan puts the island back at rest. The landed count only goes up, so
  // Replay never takes a ticked dig row back.
  useEffect(() => {
    if (clock === null) return;
    landedRef.current = 0;
    setLanded(0);
    if (plan === null) clock.rest();
    else clock.play(plan);
    bus.emit(clock.frame());
    setEnded(clock.status === "ended");
  }, [clock, plan, bus]);

  useEffect(() => {
    if (clock === null) return;
    return bus.subscribe((frame) => {
      const now = discreteAt(frame.plan, frame.t).applied;
      if (now > landedRef.current) {
        landedRef.current = now;
        setLanded(now);
      }
      setEnded(clock.status === "ended");
    });
  }, [bus, clock]);

  // The scene stops drawing when the island scrolls off a phone screen. The timer keeps the clock, and so the
  // ledger rows, moving all the same.
  useEffect(() => {
    if (clock === null) return;
    const timer = window.setInterval(() => {
      if (clock.status !== "playing") return;
      clock.advance(TIMER_MS);
      bus.emit(clock.frame());
    }, TIMER_MS);
    return () => window.clearInterval(timer);
  }, [clock, bus]);

  useEffect(() => {
    if (clock !== null) onClock?.({ bus, clock });
  }, [bus, clock, onClock]);

  const replay = useCallback(() => {
    clock?.replay();
    if (clock) bus.emit(clock.frame());
    setEnded(false);
  }, [clock, bus]);

  return { reduced, layout, bus, clock, landed, ended, replay };
}
