"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CheckClock } from "@/components/check/clock";
import { CheckScreen } from "@/components/check/CheckScreen";
import { type CheckRun, freshRun, unknownRun } from "@/components/check/types";
import type { FrameBus } from "@/lib/frameBus";
import { parseHuntId } from "@/lib/game/reveal";
import { GAPS_MS, reviveCheck, type SavedFile, stepsOf } from "./saved";

const ANY_COUNT = 2n ** 256n - 1n;

declare global {
  interface Window {
    /** The island's clock and frame bus, for the run that measures when each row ticks against the island. */
    __sooduCheck?: { bus: FrameBus; clock: CheckClock };
  }
}

const publishClock = (handles: { bus: FrameBus; clock: CheckClock }) => {
  window.__sooduCheck = handles;
};

function initialRun(idParam: string | null): CheckRun {
  const asked = idParam === null ? null : parseHuntId(idParam, ANY_COUNT);
  return asked === null ? unknownRun(null, false) : freshRun(asked, false);
}

/**
 * Lab only. Plays a saved real check back with fixed gaps, so the screen can be reviewed without asking Zama's
 * relayer anything. The gaps are pacing, never shown as measured times.
 */
export function RecordedCheck({ idParam }: { idParam: string | null }) {
  const router = useRouter();
  const wrapRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState<SavedFile | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [run, setRun] = useState<CheckRun>(() => initialRun(idParam));
  const [known, setKnown] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void import("@/data/lab/checks.json").then((module) => {
      if (!cancelled) setSaved(module.default as unknown as SavedFile);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const wrap = wrapRef.current;
    if (!bar || !wrap) return;
    const measure = () => wrap.style.setProperty("--lab-h", `${bar.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (saved === null) return;
    const asked = idParam === null ? null : parseHuntId(idParam, BigInt(saved.huntCount));
    const record = asked === null ? undefined : saved.checks[asked.toString()];
    if (asked === null || record === undefined) {
      setKnown(false);
      setRun(unknownRun(idParam === null ? null : parseHuntId(idParam, ANY_COUNT), false));
      return;
    }
    const check = reviveCheck(record);
    const steps = stepsOf(check);
    setKnown(true);
    setRun({ ...freshRun(asked, false), chain: check.chain });
    const timers: number[] = [];
    let elapsed = 0;
    steps.forEach((step, index) => {
      elapsed += GAPS_MS[step];
      const at = elapsed;
      const last = index === steps.length - 1;
      timers.push(
        window.setTimeout(() => {
          setRun((current) => ({ ...current, at: { ...current.at, [step]: at }, ...(last ? { check, over: true } : {}) }));
        }, at),
      );
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [saved, idParam, attempt]);

  const ask = useCallback((huntId: bigint) => router.replace(`/lab/check?id=${huntId}&preview=recorded`, { scroll: false }), [router]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  const huntCount = saved === null ? null : BigInt(saved.huntCount);
  const liveHref = run.huntId === null ? "/lab/check" : `/lab/check?id=${run.huntId}`;
  const note =
    (known || saved === null) && run.huntId !== null
      ? `Replay of a saved check of hunt #${run.huntId}. Live mode runs it in your browser.`
      : "There is no saved check for this one. Live mode runs it in your browser.";

  return (
    <div ref={wrapRef} className="ck-lab-wrap">
      <CheckScreen run={run} idParam={idParam} huntCount={huntCount} onAsk={ask} onRetry={retry} onClock={publishClock}>
        <div ref={barRef} className="ck-lab">
          <span>{note}</span>
          <Link className="btn btn-small btn-ghost" href={liveHref} prefetch={false}>
            Run it live
          </Link>
        </div>
      </CheckScreen>
    </div>
  );
}
