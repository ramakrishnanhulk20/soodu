"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mark } from "@/components/hero/Mark";
import type { FrameBus } from "@/lib/frameBus";
import { parseHuntId } from "@/lib/game/reveal";
import { describeHunt } from "@/lib/timeline";
import type { CheckClock } from "./clock";
import { CheckIsland } from "./CheckIsland";
import { HuntPicker } from "./HuntPicker";
import { Ledger } from "./Ledger";
import { BLANK_VIEW, buildIslandPlan, ledgerOf, planKindOf } from "./model";
import { useCheckStage } from "./stage";
import { type CheckRun, unknownRun } from "./types";
import "@/components/hero/hero-layout.css";
import "@/components/play/textOnMainThread";
import "./check.css";

// Larger than any hunt count, so a number is judged by its shape alone until the real count is known.
const ANY_COUNT = 2n ** 256n - 1n;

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
  const [refused, setRefused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRefused(false);
  }, [idParam]);

  const run = useMemo(() => (refused ? unknownRun(null, given.measured) : given), [refused, given]);
  const asking = blank && !refused;

  const kind = planKindOf(run);
  const planKey = kind === null ? null : `${kind}:${run.huntId}`;
  const plan = useMemo(() => (kind === null ? null : buildIslandPlan(run, kind)), [planKey]);
  const { reduced, layout, bus, clock, landed, ended, replay } = useCheckStage(plan, onClock);
  const view = useMemo(() => (asking ? BLANK_VIEW : ledgerOf(run, landed)), [asking, run, landed]);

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
