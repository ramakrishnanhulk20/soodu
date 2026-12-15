"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CheckStep } from "@/lib/game/reveal";
import { useRoundCheck } from "@/lib/game/useRoundCheck";
import { type RoundRun, needsRoundActions } from "./model";
import { RoundScreen, askedRound } from "./RoundScreen";

// Privy and the Zama signer come with this chunk, so they load only when a finished check asks for it.
const RoundActionsHost = dynamic(() => import("./RoundActionsHost").then((module) => module.RoundActionsHost), { ssr: false });

type StepTimes = Partial<Record<CheckStep, number>>;

/**
 * How long each step of the running check took, for the ledger. Only a check this page saw start is timed: a
 * check that was already running when the page mounted shows its ticks without times.
 */
function useStepTimes(checking: boolean, steps: readonly CheckStep[]): StepTimes {
  const [at, setAt] = useState<StepTimes>({});
  const startedAt = useRef<number | null>(null);
  const seen = useRef(0);

  useEffect(() => {
    if (checking && steps.length === 0) {
      startedAt.current = performance.now();
      seen.current = 0;
      setAt({});
      return;
    }
    const from = startedAt.current;
    if (from === null || steps.length <= seen.current) return;
    const now = Math.round(performance.now() - from);
    const fresh = steps.slice(seen.current);
    seen.current = steps.length;
    setAt((current) => {
      const next = { ...current };
      for (const step of fresh) next[step] = now;
      return next;
    });
  }, [checking, steps]);

  return at;
}

interface RunningProps {
  roundId: bigint | null;
  idParam: string | null;
  base: string;
  playHref: string;
}

function Running({ roundId, idParam, base, playHref }: RunningProps) {
  const router = useRouter();
  const live = useRoundCheck(roundId);
  const at = useStepTimes(live.checking, live.steps);

  const failure = live.error?.code ?? null;
  const run = useMemo<RoundRun>(
    () => ({ roundId, check: live.check, checking: live.checking, steps: live.steps, at, failure }),
    [roundId, live.check, live.checking, live.steps, at, failure],
  );
  const ask = useCallback((asked: bigint) => router.push(`${base}/${asked}`), [router, base]);

  const check = live.check;
  const due = check !== null && needsRoundActions(check);

  return (
    <RoundScreen
      run={run}
      idParam={idParam}
      onAsk={ask}
      onRetry={live.again}
      playHref={playHref}
      blank={idParam === null}
      actions={due && check !== null ? <RoundActionsHost check={check} onChanged={live.again} /> : null}
    />
  );
}

interface LiveRoundProps {
  /** The round number in the page's address, or null when there is none. */
  idParam: string | null;
  /** The route this screen lives on: another round is `${base}/<number>`. */
  base: string;
  playHref: string;
}

/** The round's check running for real: your browser, Sepolia and Zama's relayer. Signing in only loads when a button is due. */
export function LiveRound({ idParam, base, playHref }: LiveRoundProps) {
  const roundId = askedRound(idParam);
  // Keyed on the round, so one round's step times never show on another's ledger.
  return <Running key={roundId === null ? "none" : roundId.toString()} roundId={roundId} idParam={idParam} base={base} playHref={playHref} />;
}
