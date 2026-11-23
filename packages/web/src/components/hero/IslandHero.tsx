"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Layout } from "@/components/island/constants";
import type { WideFrame } from "@/components/island/framing";
import { FrameBus } from "@/lib/frameBus";
import { ReplayClock } from "@/lib/replayClock";
import { useCanvasTurn } from "@/lib/useCanvasTurn";
import type { HeroHunt } from "@/lib/replays";
import { buildPlan, describeHunt, discreteAt, type Discrete } from "@/lib/timeline";
import { ChainCard } from "./ChainCard";
import { ClueCard } from "./ClueCard";
import { Counter } from "./Counter";
import { Hint } from "./Hint";
import { Nav } from "./Nav";
import { SceneLoader } from "./SceneLoader";
import { VerifyLink } from "./VerifyLink";
import "./hero-layout.css";

const HINT_MS = 8000;

function layoutFor(width: number): Layout {
  if (width < 1024) return "mobile";
  if (width < 1280) return "laptop";
  return "desktop";
}

// Where the copy ends and where the replay bar starts, so the island can be placed in the space between.
function measureFrame(section: HTMLElement): WideFrame | null {
  const bar = section.querySelector<HTMLElement>(".hero-hud");
  const copy = section.querySelector<HTMLElement>(".hero-copy");
  if (!bar || !copy || window.innerWidth < 1024) return null;
  const box = section.getBoundingClientRect();
  let copyRight = 0;
  const range = document.createRange();
  for (const line of copy.querySelectorAll<HTMLElement>(".hero-chip, .hero-title span, .hero-lead, .hero-actions, .hero-small")) {
    range.selectNodeContents(line);
    for (const rect of range.getClientRects()) copyRight = Math.max(copyRight, rect.right - box.left);
  }
  return { barTop: bar.getBoundingClientRect().top - box.top, copyRight };
}

export function IslandHero({ hunts }: { hunts: HeroHunt[] }) {
  const plans = useMemo(() => hunts.map(buildPlan), [hunts]);
  const bus = useMemo(() => new FrameBus(), []);
  const sectionRef = useRef<HTMLElement>(null);

  const [reduced, setReduced] = useState<boolean | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [tabVisible, setTabVisible] = useState(true);
  const [ready, setReady] = useState(false);
  const [hintGone, setHintGone] = useState(false);
  const [frame, setFrame] = useState<WideFrame | null>(null);
  const [view, setView] = useState<Discrete>({
    huntIndex: 0,
    landed: 0,
    applied: 0,
    ended: false,
    captionHunt: 0,
    captionApplied: 0,
    captionEnded: false,
    leaving: false,
  });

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
      setReady(false);
      setLayout(next);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // The hero's canvas draws only while it is the canvas covering most of the screen.
  const inView = useCanvasTurn("hero", sectionRef, true);

  useEffect(() => {
    const onVisibility = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useLayoutEffect(() => {
    const section = sectionRef.current;
    const bar = section?.querySelector<HTMLElement>(".hero-hud");
    const copy = section?.querySelector<HTMLElement>(".hero-copy");
    if (!section || !bar || !copy) return;
    const measure = () => {
      section.style.setProperty("--bar-h", `${bar.offsetHeight}px`);
      const next = measureFrame(section);
      setFrame((prev) => {
        if (!next || !prev) return next;
        return Math.abs(prev.barTop - next.barTop) < 0.5 && Math.abs(prev.copyRight - next.copyRight) < 0.5 ? prev : next;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(section);
    observer.observe(bar);
    observer.observe(copy);
    window.addEventListener("resize", measure);
    // The headline changes width when the display font arrives.
    void document.fonts?.ready.then(measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setHintGone(true), HINT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const clock = useMemo(
    () => (reduced === null || plans.length === 0 ? null : new ReplayClock(plans, reduced)),
    [plans, reduced],
  );

  // With reduced motion nothing ever advances the clock, so its one resting frame is published straight away.
  useEffect(() => {
    if (clock && reduced) bus.emit(clock.frame());
  }, [clock, reduced, bus]);

  // The cards change a handful of times per hunt, so they use React state. The counter and the chain rows
  // listen to the bus themselves and never cause a React render per frame.
  useEffect(() => {
    let lastKey = "";
    return bus.subscribe((frame) => {
      const { plan, huntIndex, t } = frame;
      const state = discreteAt(plan, t);
      const leaving = t >= plan.exitStart;
      const next = (huntIndex + 1) % plans.length;
      const nextView: Discrete = leaving
        ? { huntIndex, ...state, captionHunt: next, captionApplied: 0, captionEnded: false, leaving }
        : {
            huntIndex,
            ...state,
            captionHunt: huntIndex,
            captionApplied: state.applied,
            captionEnded: state.ended,
            leaving,
          };
      const key = [
        nextView.huntIndex,
        nextView.landed,
        nextView.applied,
        nextView.ended,
        nextView.captionHunt,
        nextView.captionApplied,
        nextView.captionEnded,
        nextView.leaving,
      ].join(":");
      if (key !== lastKey) {
        lastKey = key;
        setView(nextView);
      }
    });
  }, [bus, plans.length]);

  const onReady = useCallback(() => setReady(true), []);
  const onDrag = useCallback(() => setHintGone(true), []);

  const hunt = hunts[view.huntIndex] ?? null;
  const captionPlan = plans[view.captionHunt] ?? plans[0] ?? null;
  // On wide screens the island waits for the first measurement of the copy and the bar, so it never jumps.
  const canShow = clock !== null && layout !== null && (layout === "mobile" || frame !== null);

  return (
    <section ref={sectionRef} className="hero" aria-label="Soodu, a confidential treasure hunt">
      <Nav />

      <div className="hero-world" data-ready={ready ? "yes" : "no"}>
        <div className="hero-canvas" role="img" aria-label={hunt ? describeHunt(hunt) : "Replay of a hunt on Sepolia"}>
          {canShow && (
            <SceneLoader
              key={layout}
              bus={bus}
              clock={clock}
              layout={layout}
              frame={frame}
              reduced={reduced === true}
              active={inView && tabVisible}
              onReady={onReady}
              onDrag={onDrag}
            />
          )}
        </div>
        <Hint gone={hintGone} />
      </div>
      <div className="hero-scrim" aria-hidden />

      <div className="hero-copy">
        <p className="hero-chip">
          <span className="hero-chip-dot" aria-hidden />
          LIVE ON SEPOLIA · BUILT ON ZAMA
        </p>
        <h1 className="hero-title face-display">
          <span>Dig for treasure</span> <span><em>only</em> you can see.</span>
        </h1>
        <p className="hero-lead">
          Every clue in Soodu is encrypted for you alone. Pay 5 cUSDT, dig six times, follow the heat. Nobody else, not
          even us, knows how close you are.
        </p>
        <div className="hero-actions">
          <Link className="btn btn-large" href="/play" prefetch={false}>
            Start a hunt
          </Link>
          <a className="btn btn-large btn-ghost" href="#how">
            Watch a real hunt
          </a>
        </div>
        <p className="hero-small">Free test money included. No wallet needed: sign in with Google or email.</p>
      </div>

      <div className="hero-hud">
        <Counter bus={bus} />
        {captionPlan && <ClueCard plan={captionPlan} applied={view.captionApplied} ended={view.captionEnded} />}
        <ChainCard bus={bus} hunt={hunt} landed={view.landed} />
        <VerifyLink hunt={hunt} shown={view.ended && !view.leaving} />
      </div>
    </section>
  );
}
