"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ActionsView, ActionsPanel } from "@/components/check/ActionsPanel";
import { LiveRound } from "@/components/round/LiveRound";
import { type RoundRun, needsRoundActions, publishCopyOf } from "@/components/round/model";
import { RoundScreen, askedRound } from "@/components/round/RoundScreen";
import type { CheckStep } from "@/lib/game/reveal";
import { type SavedRounds, describeLabel, reviveCheck } from "./saved";

const BASE = "/lab/island/round";
const PLAY = "/lab/island/play";
/** The gaps a saved check is played back with. They are for pacing only and are never shown as times. */
const GAPS_MS: Record<CheckStep, number> = { read: 600, opened: 4200, signed: 700, rules: 900 };

function useSavedRounds(): SavedRounds | null {
  const [saved, setSaved] = useState<SavedRounds | null>(null);
  useEffect(() => {
    let cancelled = false;
    void import("@/data/lab/round-checks.json").then((module) => {
      if (!cancelled) setSaved(module.default as unknown as SavedRounds);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return saved;
}

/** The page with the lab's bar fixed under it, and room left for the bar. */
function LabWrap({ bar, children }: { bar: ReactNode; children: ReactNode }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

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

  return (
    <div ref={wrapRef} className="ck-lab-wrap">
      {children}
      <div ref={barRef} className="ck-lab" style={{ flexWrap: "wrap" }}>
        {bar}
      </div>
    </div>
  );
}

function SavedLinks({ saved, current }: { saved: SavedRounds | null; current: string | null }) {
  if (saved === null) return null;
  return (
    <>
      {Object.keys(saved.checks).map((label) => (
        <Link key={label} className="ck-link" href={`${BASE}/${label.split("-")[0]}?preview=${label}`} prefetch={false} aria-current={label === current ? "page" : undefined}>
          {describeLabel(label)}
        </Link>
      ))}
    </>
  );
}

/** Lab only. The round's check running for real, with the saved checks one tap away. */
export function LiveRoundLab({ idParam }: { idParam: string | null }) {
  const saved = useSavedRounds();
  return (
    <LabWrap
      bar={
        <>
          <span>Live. Each finished round asks Zama&apos;s relayer once. Saved checks ask nothing:</span>
          <SavedLinks saved={saved} current={null} />
        </>
      }
    >
      <LiveRound idParam={idParam} base={BASE} playHref={PLAY} />
    </LabWrap>
  );
}

interface RecordedRoundProps {
  idParam: string | null;
  /** The saved check's name. */
  label: string;
  /** Draws the publish panel as the round's winner would see it. */
  player: boolean;
}

/**
 * Lab only. Plays a saved real round check back with fixed gaps, so the screen can be reviewed without asking
 * Zama's relayer anything. Its reveal and publish buttons only move the panel to its working state: nothing is sent.
 */
export function RecordedRound({ idParam, label, player }: RecordedRoundProps) {
  const router = useRouter();
  const saved = useSavedRounds();
  const [attempt, setAttempt] = useState(0);
  const [steps, setSteps] = useState<CheckStep[]>([]);
  const [over, setOver] = useState(false);
  const [pressed, setPressed] = useState<"reveal" | "publish" | null>(null);

  const record = saved?.checks[label];
  const check = useMemo(() => (record === undefined ? null : reviveCheck(record)), [record]);

  useEffect(() => {
    setSteps([]);
    setOver(false);
    setPressed(null);
    if (check === null) return;
    const order: CheckStep[] = check.chain.stage === 1 ? ["read"] : ["read", "opened", "signed", "rules"];
    const timers: number[] = [];
    let elapsed = 0;
    order.forEach((step, index) => {
      elapsed += GAPS_MS[step];
      timers.push(
        window.setTimeout(() => {
          setSteps((current) => [...current, step]);
          if (index === order.length - 1) setOver(true);
        }, elapsed),
      );
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [check, attempt]);

  const missing = saved !== null && check === null;
  const run = useMemo<RoundRun>(
    () => ({ roundId: check?.chain.roundId ?? askedRound(idParam), check: over ? check : null, checking: !over && !missing, steps, at: {}, failure: missing ? "unknown-round" : null }),
    [check, idParam, over, steps, missing],
  );

  const own = player && check !== null && check.chain.stage >= 3 ? check.books.find((book) => !book.published && book.player === check.chain.winner) : undefined;
  const view = useMemo<ActionsView | null>(() => {
    if (!over || check === null || !needsRoundActions(check)) return null;
    const canReveal = check.chain.stage !== 4;
    if (!canReveal && own === undefined) return null;
    return {
      phase: pressed === null ? "idle" : pressed === "reveal" ? "revealing" : "publishing",
      step: pressed === "reveal" ? "Asking for the reveal" : pressed === "publish" ? "Publishing your book" : null,
      signedIn: player,
      isPlayer: player ? own !== undefined : null,
      canReveal,
      canPublish: own !== undefined,
      error: null,
      reveal: () => setPressed("reveal"),
      publish: () => setPressed("publish"),
      retry: () => undefined,
    };
  }, [over, check, own, pressed, player]);

  const ask = useCallback(
    (roundId: bigint) => {
      const labels = Object.keys(saved?.checks ?? {}).filter((name) => name.startsWith(`${roundId}-`));
      router.push(`${BASE}/${roundId}?preview=${labels[labels.length - 1] ?? "none"}`);
    },
    [router, saved],
  );
  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  const liveHref = run.roundId === null ? BASE : `${BASE}/${run.roundId}`;
  return (
    <LabWrap
      bar={
        <>
          <span>{missing ? "There is no saved check with this name." : `Saved check ${describeLabel(label)}, played back. Nothing is asked of Zama's relayer, and the buttons send nothing.`}</span>
          <SavedLinks saved={saved} current={label} />
          <Link className="btn btn-small btn-ghost" href={liveHref} prefetch={false}>
            Run it live
          </Link>
        </>
      }
    >
      <RoundScreen
        run={run}
        idParam={idParam}
        onAsk={ask}
        onRetry={retry}
        playHref={PLAY}
        actions={view === null ? null : <ActionsPanel view={view} publishCopy={own === undefined ? null : publishCopyOf(own.bookId)} />}
      />
    </LabWrap>
  );
}
