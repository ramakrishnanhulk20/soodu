"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GameActions } from "@/lib/game/machine";
import { PlayScreen } from "./PlayScreen";
import { parseRecording, type RecordedView } from "./views";

const SPEEDS = [1, 4, 10] as const;
// A rest at the end of the recording, so the last view stays up before it starts over.
const END_HOLD_MS = 6000;

const NOTHING: GameActions = {
  playAsGuest: () => undefined,
  signIn: () => undefined,
  signOut: () => undefined,
  showPrivate: () => undefined,
  getTestMoney: () => undefined,
  start: () => undefined,
  dig: () => undefined,
  stop: () => undefined,
  retry: () => undefined,
  newHunt: () => undefined,
};

function Replay({ views, initialSpeed, sound, startTime }: { views: RecordedView[]; initialSpeed: number; sound: boolean; startTime: boolean }) {
  const [speed, setSpeed] = useState(initialSpeed);
  const [index, setIndex] = useState(0);
  const speedRef = useRef(speed);
  const barRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const total = views.length;
  const huntId = views.findLast((entry) => entry.view.hunt !== null)?.view.hunt?.id ?? null;

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const end = views[total - 1].t + END_HOLD_MS;
    let position = 0;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      position = (position + (now - last) * speedRef.current) % end;
      last = now;
      let next = 0;
      while (next + 1 < total && views[next + 1].t <= position) next++;
      // One view per frame, in order: the screen reacts to changes between views (a hunt starting, a clue landing),
      // so a fast replay or a frame that came late must not jump over one.
      setIndex((current) => (next < current ? 0 : next > current ? current + 1 : current));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [views, total]);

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

  return (
    <div ref={wrapRef} data-view-index={index} data-view-total={total}>
      <PlayScreen view={views[index].view} actions={NOTHING} sound={sound} startTime={startTime} viewTime={views[index].t} />
      <div ref={barRef} className="pl-replay">
        <span>{`Replay of hunt #${huntId ?? "?"} · ${speed}x · view ${index + 1} of ${total}`}</span>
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

/** Review modes for the lab: one saved view held still, or the whole saved hunt played back on its own times. */
export function RecordedPlay({ preview, speed, sound = false, startTime = false }: { preview: string; speed: number; sound?: boolean; startTime?: boolean }) {
  const [views, setViews] = useState<RecordedView[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void import("@/data/lab/play-views.json").then((module) => {
      if (!cancelled) setViews(parseRecording(module.default));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (views === null || views.length === 0) return <div className="pl-root" />;
  if (preview === "replay") return <Replay views={views} initialSpeed={speed} sound={sound} startTime={startTime} />;
  const number = Math.min(views.length - 1, Math.max(0, Math.trunc(Number(preview)) || 0));
  return (
    <div data-view-index={number} data-view-total={views.length}>
      <PlayScreen view={views[number].view} actions={NOTHING} sound={sound} />
    </div>
  );
}
