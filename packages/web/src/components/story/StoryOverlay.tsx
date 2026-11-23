"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { FrameBus } from "@/lib/frameBus";
import { SQUARES } from "@/lib/heat";
import { scrambleHandles, SETTLED_MS } from "@/lib/scramble";
import { clueCardFor, counterAt } from "@/lib/timeline";
import type { StoryDirector } from "./director";
import { Check, Padlock } from "./Icons";
import type { OverlayRefs } from "./StoryProps";

const FLIP_EVERY_MS = 1600;

interface FlipCardProps {
  on: boolean;
  reduced: boolean;
  squareHandle: string;
  clueHandle: string;
  clueText: string;
}

// The card of the fourth story step. The front is what the chain sees: two handles that scramble before they settle.
// The back is the clue only the player can read. With reduced motion both faces sit side by side and nothing flips.
function FlipCard({ on, reduced, squareHandle, clueHandle, clueText }: FlipCardProps) {
  const [face, setFace] = useState<"front" | "back">("front");
  const squareRef = useRef<HTMLDivElement>(null);
  const clueRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFace("front");
    if (!on || reduced) return;
    const timer = window.setInterval(() => setFace((now) => (now === "front" ? "back" : "front")), FLIP_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [on, reduced]);

  useEffect(() => {
    const paint = (age: number) => {
      const [left, right] = scrambleHandles(squareHandle, clueHandle, age);
      if (squareRef.current) squareRef.current.textContent = left;
      if (clueRef.current) clueRef.current.textContent = right;
    };
    if (reduced || !on || face !== "front") {
      paint(Infinity);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = () => {
      const age = performance.now() - start;
      paint(age);
      if (age < SETTLED_MS) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [on, face, reduced, squareHandle, clueHandle]);

  return (
    <div className="story-card" data-face={face} data-flat={reduced ? "yes" : "no"}>
      <div className="card-spin">
        <div className="card-face card-front">
          <div className="card-label">
            <Padlock size={12} />
            THE CHAIN SEES
          </div>
          <div ref={squareRef} className="card-mono face-mono" />
          <div ref={clueRef} className="card-mono face-mono" />
        </div>
        <div className="card-face card-back">
          <div className="card-label card-label-you">YOU SEE</div>
          <p className="card-clue">{clueText}</p>
        </div>
      </div>
    </div>
  );
}

interface StoryOverlayProps {
  director: StoryDirector;
  bus: FrameBus;
  step: number;
  reduced: boolean;
  refs: RefObject<OverlayRefs>;
}

export function StoryOverlay({ director, bus, step, reduced, refs }: StoryOverlayProps) {
  const numberRef = useRef<HTMLSpanElement>(null);
  const plan = director.plan;
  const secondDig = plan.hunt.digs[1];

  useEffect(() => {
    return bus.subscribe((frame) => {
      const node = numberRef.current;
      if (!node) return;
      // The count after the last dig, never the exit step that resets it to 256.
      const text = String(Math.round(counterAt(frame.plan, Math.min(frame.t, frame.plan.exitStart - 1))));
      if (node.textContent !== text) node.textContent = text;
    });
  }, [bus]);

  return (
    <div className="story-overlay" aria-hidden>
      <div className="story-hud" data-on={step >= 3 && step <= 5 ? "yes" : "no"}>
        <span className="story-hud-label">Squares it could still be:</span>
        <span ref={numberRef} className="story-hud-number face-display">
          {SQUARES}
        </span>
      </div>

      <div
        className="anchor"
        style={{ opacity: 0 }}
        ref={(element) => {
          refs.current.stack = element;
        }}
      >
        <div className="anchor-inner stack-pill">+100 cUSDT</div>
      </div>

      <div
        className="anchor"
        style={{ opacity: 0 }}
        ref={(element) => {
          refs.current.padlock = element;
        }}
      >
        <div className="anchor-inner lock-pill">
          <Padlock size={14} />
        </div>
      </div>

      <div
        className="anchor"
        ref={(element) => {
          refs.current.card = element;
        }}
      >
        <div className="anchor-inner card-holder" data-on={step === 4 ? "yes" : "no"}>
          <FlipCard
            on={step === 4}
            reduced={reduced}
            squareHandle={secondDig.squareHandle}
            clueHandle={secondDig.clueHandle}
            clueText={clueCardFor(plan, 2, false).text}
          />
        </div>
      </div>

      {plan.hunt.digs.map((dig, i) => (
        <div
          key={`${dig.square}-${i}`}
          className="anchor anchor-check"
          style={{ opacity: 0 }}
          ref={(element) => {
            refs.current.checks[i] = element;
          }}
        >
          <div className="anchor-inner">
            <Check size={18} />
          </div>
        </div>
      ))}
    </div>
  );
}
