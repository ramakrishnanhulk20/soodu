"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { IslandActions } from "@/lib/game/islandMachine";
import type { Island } from "@/lib/game/useIsland";
import type { Seat } from "./IslandCards";
import { IslandScreen } from "./IslandScreen";
import { parseIslandRecording, type RecordedIsland } from "./views";

const SPEEDS = [1, 4, 10] as const;
// A rest at the end of the recording, so the last view stays up before it starts over.
const END_HOLD_MS = 6000;
// The player's own thinking time between two moves is cut to this much. Every wait keeps the length it had.
const IDLE_CAP_MS = 12_000;
const WAITING: ReadonlySet<string> = new Set(["loading", "busy", "closing"]);

const NOTHING: IslandActions = {
  showPrivate: () => undefined,
  getTestMoney: () => undefined,
  buy: () => undefined,
  dig: () => undefined,
  settle: () => undefined,
  claim: () => undefined,
  openRound: () => undefined,
  retry: () => undefined,
  dismiss: () => undefined,
};

const NO_SEAT = { error: null, playAsGuest: () => undefined, signIn: () => undefined, signOut: () => undefined, retry: () => undefined };

function shown(entry: RecordedIsland): { island: Island; seat: Seat } {
  return { island: { ...entry.view, ...NOTHING }, seat: { ...NO_SEAT, phase: entry.solo, isGuest: entry.isGuest } };
}

/** When each view comes up in the replay, in milliseconds from its start. */
function playTimes(views: RecordedIsland[]): number[] {
  let at = 0;
  return views.map((entry, index) => {
    if (index > 0) {
      const before = views[index - 1]!;
      const gap = entry.t - before.t;
      at += WAITING.has(before.view.phase) ? gap : Math.min(gap, IDLE_CAP_MS);
    }
    return at;
  });
}

function roundsIn(views: RecordedIsland[]): string {
  const ids = [...new Set(views.flatMap((entry) => (entry.view.round === null ? [] : [entry.view.round.id])))];
  if (ids.length === 0) return "the island";
  return ids.length === 1 ? `round #${ids[0]}` : `rounds #${ids[0]} to #${ids[ids.length - 1]}`;
}

function Replay({ views, initialSpeed, from, sound, roundHref }: { views: RecordedIsland[]; initialSpeed: number; from: number; sound: boolean; roundHref: (roundId: bigint) => string }) {
  const [speed, setSpeed] = useState(initialSpeed);
  const first = Math.min(views.length - 1, Math.max(0, from));
  const [index, setIndex] = useState(first);
  const speedRef = useRef(speed);
  const barRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const total = views.length;
  const times = useMemo(() => playTimes(views), [views]);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const end = times[total - 1]! + END_HOLD_MS;
    let position = times[first]!;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      position = (position + (now - last) * speedRef.current) % end;
      last = now;
      let next = 0;
      while (next + 1 < total && times[next + 1]! <= position) next++;
      setIndex((current) => (current === next ? current : next));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [times, total, first]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    const wrap = wrapRef.current;
    if (!bar || !wrap) return;
    const measure = () => wrap.style.setProperty("--replay-h", `${bar.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  const { island, seat } = shown(views[index]!);
  return (
    <div ref={wrapRef} data-view-index={index} data-view-total={total}>
      <IslandScreen island={island} seat={seat} sound={sound} roundHref={roundHref} />
      <div ref={barRef} className="pl-replay">
        <span>{`Replay of ${roundsIn(views)} · ${speed}x · view ${index + 1} of ${total}`}</span>
        <span className="pl-replay-buttons">
          {SPEEDS.map((value) => (
            <button key={value} type="button" className="pl-replay-button" aria-pressed={speed === value} onClick={() => setSpeed(value)}>
              {`${value}x`}
            </button>
          ))}
        </span>
      </div>
    </div>
  );
}

/**
 * One saved view held still. A round that has just closed stays on the board from the views before it, so a view
 * with a result is shown the way it came: the last view of that round first, then the view itself.
 */
function Still({ views, number, sound, roundHref }: { views: RecordedIsland[]; number: number; sound: boolean; roundHref: (roundId: bigint) => string }) {
  const result = views[number]!.view.result;
  const before = result === null ? -1 : views.findLastIndex((entry, at) => at < number && entry.view.books.length > 0 && entry.view.round?.id === result.roundId);
  const [at, setAt] = useState(before >= 0 ? before : number);

  useEffect(() => {
    setAt(number);
  }, [number]);

  const { island, seat } = shown(views[at]!);
  return (
    <div data-view-index={at} data-view-total={views.length}>
      <IslandScreen island={island} seat={seat} sound={sound} roundHref={roundHref} />
    </div>
  );
}

/**
 * Review modes for the lab: one saved view held still, or the whole saved session played back, from its start or
 * from view `from`. Nothing here reads the chain or asks Zama for anything, and no button does anything.
 */
export function IslandReplay({ preview, speed, from = 0, sound = false, roundBase }: { preview: string; speed: number; from?: number; sound?: boolean; roundBase: string }) {
  const [views, setViews] = useState<RecordedIsland[] | null>(null);
  const roundHref = useCallback((roundId: bigint) => `${roundBase}/${roundId}`, [roundBase]);

  useEffect(() => {
    let cancelled = false;
    void import("@/data/lab/island-views.json").then((module) => {
      if (!cancelled) setViews(parseIslandRecording(module.default));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (views === null || views.length === 0) return <div className="pl-root il-root" />;
  if (preview === "replay") return <Replay views={views} initialSpeed={speed} from={from} sound={sound} roundHref={roundHref} />;
  const number = Math.min(views.length - 1, Math.max(0, Math.trunc(Number(preview)) || 0));
  return <Still views={views} number={number} sound={sound} roundHref={roundHref} />;
}
