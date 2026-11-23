"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mark } from "@/components/hero/Mark";
import type { Layout } from "@/components/island/constants";
import { FrameBus } from "@/lib/frameBus";
import { parseHuntId } from "@/lib/game/reveal";
import { describeHunt, discreteAt } from "@/lib/timeline";
import { CheckClock } from "./clock";
import { CheckIsland } from "./CheckIsland";
import { HuntPicker } from "./HuntPicker";
import { Ledger } from "./Ledger";
import { BLANK_VIEW, buildIslandPlan, ledgerOf, planKindOf } from "./model";
import { type CheckRun, unknownRun } from "./types";
import "@/components/hero/hero-layout.css";
import "@/components/play/textOnMainThread";
import "./check.css";

// Larger than any hunt count, so a number is judged by its shape alone until the real count is known.
const ANY_COUNT = 2n ** 256n - 1n;
const TIMER_MS = 100;

function layoutFor(width: number): Layout {
  if (width < 1024) return "mobile";
  if (width < 1280) return "laptop";
  return "desktop";
}

interface CheckScreenProps {
  run: CheckRun;
  /** The id in the page's address. */
  idParam: string | null;
  huntCount: bigint | null;
  /** The visitor chose another hunt. */
  onAsk: (huntId: bigint) => void;
  onRetry: () => void;
  /** The real route with no hunt in its address: asks for a number instead of saying there is no such hunt. */
  blank?: boolean;
  /** The reveal and publish panels, drawn under the ledger's steps. */
  actions?: ReactNode;
  /** Hands the lab page the island's clock and frame bus, so a run can measure when rows tick against the island. */
  onClock?: (handles: { bus: FrameBus; clock: CheckClock }) => void;
  /** The lab page's bar. */
  children?: ReactNode;
}

export function CheckScreen({ run: given, idParam, huntCount, onAsk, onRetry, blank = false, actions, onClock, children }: CheckScreenProps) {
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [refused, setRefused] = useState(false);
  const [landed, setLanded] = useState(0);
  const [ended, setEnded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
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

  useEffect(() => {
    setRefused(false);
  }, [idParam]);

  const run = useMemo(() => (refused ? unknownRun(null, given.measured) : given), [refused, given]);
  const asking = blank && !refused;
  const view = useMemo(() => (asking ? BLANK_VIEW : ledgerOf(run, landed)), [asking, run, landed]);

  const kind = planKindOf(run);
  const planKey = kind === null ? null : `${kind}:${run.huntId}`;
  const plan = useMemo(() => (kind === null ? null : buildIslandPlan(run, kind)), [planKey]);

  // A new plan starts the clock over; no plan puts the island back at rest. The ledger's landed count only goes up,
  // so Replay never takes a ticked dig row back.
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

  useEffect(() => {
    if (view.unknown || asking) inputRef.current?.focus();
  }, [view.unknown, asking, idParam, refused]);

  const parse = useCallback((input: string) => parseHuntId(input, huntCount ?? ANY_COUNT), [huntCount]);
  const ask = useCallback(
    (huntId: bigint) => {
      setRefused(false);
      if (huntId.toString() === idParam) onRetry();
      else onAsk(huntId);
    },
    [idParam, onAsk, onRetry],
  );
  const replay = useCallback(() => {
    clock?.replay();
    if (clock) bus.emit(clock.frame());
    setEnded(false);
  }, [clock, bus]);

  const label = plan === null ? "The Soodu island, waiting for a hunt" : describeHunt(plan.hunt);

  return (
    <main className="ck-root">
      <header className="ck-topbar">
        <div className="ck-topleft">
          <Link className="ck-panel ck-brand" href="/" aria-label="Soodu home">
            <Mark size={22} />
            <span className="ck-brand-word face-display">Soodu</span>
          </Link>
          <HuntPicker current={idParam} parse={parse} onAsk={ask} onRefuse={() => setRefused(true)} inputRef={inputRef} />
        </div>
        <Link className="btn btn-small ck-play-top" href="/play" prefetch={false}>
          Play
        </Link>
      </header>

      {clock !== null && layout !== null ? (
        <CheckIsland bus={bus} clock={clock} layout={layout} reduced={reduced === true} label={label} signal={plan} ended={ended} onReplay={replay} />
      ) : (
        <div className="ck-island">
          <div className="ck-stage" aria-hidden />
        </div>
      )}

      <section className="ck-ledger" aria-label="The check, step by step">
        <Ledger view={view} huntId={run.huntId} reduced={reduced === true} onRetry={onRetry} actions={actions} />
      </section>
      {children}
    </main>
  );
}
