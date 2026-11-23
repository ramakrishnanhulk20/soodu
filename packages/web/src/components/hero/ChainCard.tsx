"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import type { FrameBus } from "@/lib/frameBus";
import type { HeroHunt } from "@/lib/replays";
import { landingOf, type Frame } from "@/lib/timeline";

const HEX = "0123456789abcdef";
const SCRAMBLE_MS = 500;
const SETTLE_STEP_MS = 25;
const SETTLED_MS = SCRAMBLE_MS + 16 * SETTLE_STEP_MS;
const ROW_FADE_MS = 400;

// While a row is new its characters flicker, then they lock to the real handle one by one from the left.
function scramble(squareHandle: string, clueHandle: string, age: number): [string, string] {
  const real = squareHandle.slice(2, 10) + clueHandle.slice(2, 10);
  let mixed = "";
  for (let i = 0; i < real.length; i++) {
    const settled = age >= SCRAMBLE_MS + i * SETTLE_STEP_MS;
    mixed += settled ? real[i] : HEX[Math.floor(Math.random() * 16)];
  }
  return [`0x${mixed.slice(0, 8)}…`, `0x${mixed.slice(8)}…`];
}

interface ChainCardProps {
  bus: FrameBus;
  hunt: HeroHunt | null;
  landed: number;
}

export function ChainCard({ bus, hunt, landed }: ChainCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLOListElement>(null);
  const huntRef = useRef<HeroHunt | null>(hunt);

  const paint = useRef((frame: Frame | null) => {
    const card = cardRef.current;
    const list = rowsRef.current;
    const shownHunt = huntRef.current;
    if (!frame || !card || !list) return;
    const stale = !shownHunt || shownHunt.id !== frame.plan.hunt.id;
    const out = (frame.t - frame.plan.exitStart) / ROW_FADE_MS;
    card.style.setProperty("--rows-opacity", stale ? "0" : String(1 - Math.min(Math.max(out, 0), 1)));
    if (stale) return;
    for (let i = 0; i < list.children.length; i++) {
      const dig = shownHunt.digs[i];
      const item = list.children[i] as HTMLElement;
      if (!dig || item.dataset.settled === "yes") continue;
      const age = frame.reduced ? Infinity : frame.t - landingOf(frame.plan, i);
      const [left, right] = scramble(dig.squareHandle, dig.clueHandle, age);
      (item.querySelector("[data-square]") as HTMLElement).textContent = left;
      (item.querySelector("[data-clue]") as HTMLElement).textContent = right;
      if (age >= SETTLED_MS) item.dataset.settled = "yes";
    }
  }).current;

  useLayoutEffect(() => {
    huntRef.current = hunt;
    paint(bus.last);
  });

  useEffect(() => bus.subscribe(paint), [bus, paint]);

  const rows = hunt ? hunt.digs.slice(0, landed) : [];
  return (
    <div ref={cardRef} className="hud-card hud-chain">
      <div className="hud-label hud-chain-title">
        <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
          <rect x="2" y="5.5" width="8" height="5.5" rx="1.2" fill="currentColor" stroke="none" />
          <path d="M3.8 5.5V3.9a2.2 2.2 0 0 1 4.4 0v1.6" strokeLinecap="round" />
        </svg>
        WHAT THE CHAIN SEES
      </div>
      <ol ref={rowsRef} aria-hidden className="hud-chain-rows face-mono">
        {rows.map((dig, i) => (
          <li key={`${hunt?.id}-${i}`} className="hud-chain-row">
            <span className="hud-chain-dig">DIG {i + 1}</span>
            <span data-square />
            <span>→</span>
            <span data-clue />
          </li>
        ))}
      </ol>
      <ul className="sr-only">
        {rows.map((dig, i) => (
          <li key={`${hunt?.id}-real-${i}`}>
            Dig {i + 1}: square handle {dig.squareHandle}, clue handle {dig.clueHandle}
          </li>
        ))}
      </ul>
      <p className="hud-chain-note">Encrypted on chain. Only the player&apos;s key opens a clue.</p>
    </div>
  );
}
