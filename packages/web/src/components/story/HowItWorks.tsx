"use client";

import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PRIZES } from "@/lib/heat";
import type { HeroHunt } from "@/lib/replays";
import { buildStory } from "@/lib/story";
import type { StoryLayout } from "./distance";
import { LEAD, STEPS } from "./steps";
import { StoryStage } from "./StoryStage";
import "../hero/hero-layout.css";
import "./story.css";

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
// Where the page is read from, as a share of the screen height. On a phone the island block covers the top 46%, so
// the line sits in the middle of the space below it.
const READING_LINE_WIDE = 0.5;
const READING_LINE_NARROW = 0.73;

function Panel({ active, reduced, children }: { active: boolean; reduced: boolean; children: ReactNode }) {
  return (
    <motion.div
      className="story-panel"
      initial={false}
      animate={{ opacity: active ? 1 : 0.25, y: active || reduced ? 0 : 24 }}
      transition={{ duration: reduced ? 0.2 : 0.5, ease: EASE_OUT_EXPO }}
    >
      {children}
    </motion.div>
  );
}

function PrizeChips({ hitIndex }: { hitIndex: number }) {
  return (
    <ul className="prize-row" aria-label="Prize for finding the treasure on each dig">
      {PRIZES.map((prize, i) => (
        <li key={i} className="prize-chip" data-hit={i === hitIndex ? "yes" : "no"}>
          {`Dig ${i + 1} · ${prize}`}
        </li>
      ))}
    </ul>
  );
}

export function HowItWorks({ hunt }: { hunt: HeroHunt }) {
  const story = useMemo(() => buildStory(hunt), [hunt]);
  const slotRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [step, setStep] = useState(0);
  const [layout, setLayout] = useState<StoryLayout | null>(null);
  const [reduced, setReduced] = useState<boolean | null>(null);

  useEffect(() => {
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const widthQuery = window.matchMedia("(min-width: 1024px)");
    const onMotion = () => setReduced(motionQuery.matches);
    const onWidth = () => setLayout(widthQuery.matches ? "desktop" : "mobile");
    onMotion();
    onWidth();
    motionQuery.addEventListener("change", onMotion);
    widthQuery.addEventListener("change", onWidth);
    return () => {
      motionQuery.removeEventListener("change", onMotion);
      widthQuery.removeEventListener("change", onWidth);
    };
  }, []);

  // The active step is the one whose slot holds the reading line. Slots are stacked, so it is the last slot whose
  // top edge has passed the line.
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const wide = window.matchMedia("(min-width: 1024px)").matches;
      const line = window.innerHeight * (wide ? READING_LINE_WIDE : READING_LINE_NARROW);
      let active = 0;
      slotRefs.current.forEach((slot, i) => {
        if (slot && slot.getBoundingClientRect().top <= line) active = i;
      });
      setStep(active);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  const isReduced = reduced === true;
  const hitIndex = story.hunt.firstHitIndex as number;

  return (
    <section id="how" className="story" aria-label="How it works">
      <div className="story-rail">
        <StoryStage story={story} step={step} layout={layout} reduced={reduced} />
      </div>

      <div className="story-steps">
        <div
          className="story-slot"
          ref={(element) => {
            slotRefs.current[0] = element;
          }}
        >
          <Panel active={step === 0} reduced={isReduced}>
            <p className="story-pill">
              <span className="story-pill-dot" aria-hidden />
              {LEAD.eyebrow}
            </p>
            <h2 className="story-title face-display">
              <span>{LEAD.lines[0]}</span>
              <span>{LEAD.lines[1]}</span>
              <span>
                <em>{LEAD.lines[2]}</em>
              </span>
            </h2>
            <p className="story-lead">{LEAD.body}</p>
          </Panel>
        </div>

        {STEPS.map((copy, i) => (
          <div
            key={copy.label}
            className="story-slot"
            ref={(element) => {
              slotRefs.current[i + 1] = element;
            }}
          >
            <Panel active={step === i + 1} reduced={isReduced}>
              <div className="step-chip">
                <span className="step-num face-display">{i + 1}</span>
                {copy.label}
              </div>
              <h3 className="step-title face-display">{copy.title}</h3>
              <p className="step-body">{copy.body}</p>
              {i === 4 && <PrizeChips hitIndex={hitIndex} />}
              {i === 5 && (
                <div className="step-proof">
                  <a className="btn btn-large btn-ghost" href="#verify">
                    Check a real hunt
                  </a>
                  <a
                    className="story-tx"
                    href={`https://sepolia.etherscan.io/tx/${story.hunt.confirmReveal}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {`This was hunt #${story.hunt.id} on Sepolia ↗`}
                  </a>
                </div>
              )}
            </Panel>
          </div>
        ))}
      </div>
    </section>
  );
}
