"use client";

import { AnimatePresence } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type GameActions, type GameView, SHOVELS } from "@/lib/game/machine";
import { type StartMeasure, emptyStartClock, tickStartClock } from "@/lib/game/startClock";
import { Banner, bannerFor, CardMotion, PhaseCard, ResultCard } from "./Cards";
import { ChainToggle, type ChainChoice } from "./ChainToggle";
import { STAGES, CHAIN_VIEW } from "./copy";
import { candidatesAfter } from "@/lib/heat";
import { candidateCount, flightOf, readingsOf } from "./flight";
import { BalanceChip, ChainCaption, CounterPanel, Ladder, PlayerChip, Rack, StatusPanel, TopLeft } from "./Hud";
import { CompassIcon, SpeakerIcon } from "./Icons";
import { squareName } from "./squareName";
import { StageCanvas, useBannerSlot, useClueCard, useFlightRing, usePicker, useStage } from "./stage";
import "@/components/hero/hero-layout.css";
import "./play.css";
import "./textOnMainThread";

const STARTED_CARD_MS = 1200;
const BURIED_BANNER_FROM_MS = 1500;
const BURIED_BANNER_MS = 4000;
// With the measured wait under it the banner is two lines, and stays long enough to read both.
const BURIED_WITH_WAIT_MS = 8000;

// Phases that share one card keep it in place while their words change.
function cardKey(phase: GameView["phase"], started: boolean): string {
  if (started || phase === "starting") return "starting";
  if (phase === "ready" || phase === "paused") return "ready";
  return "entry";
}

// Once the treasure is found the screen never offers a dig, whatever phase a view claims: the shovels left are the
// engine's padding. Views recorded before the engine said so, and any late view, still render right.
function afterHit(given: GameView): GameView {
  const found = given.hunt !== null && given.hunt.hitIndex !== null;
  return found && (given.phase === "digging" || given.phase === "busy") ? { ...given, phase: "padding" } : given;
}

interface PlayScreenProps {
  view: GameView;
  actions: GameActions;
  sound?: boolean;
  /** Shows the player's own measured wait when a hunt starts. */
  startTime?: boolean;
  /** The time of this view in milliseconds, for a recording. A live screen leaves it out and the browser's clock is used. */
  viewTime?: number;
}

export function PlayScreen({ view: given, actions, sound = false, startTime = false, viewTime }: PlayScreenProps) {
  const view = afterHit(given);
  const stage = useStage(sound);
  const { director, clock, layout, sounds, muted } = stage;
  const isReduced = stage.reduced;
  const [startedId, setStartedId] = useState<bigint | null>(null);
  const [buried, setBuried] = useState(false);
  const [waited, setWaited] = useState<StartMeasure | null>(null);
  const startClock = useRef(emptyStartClock);
  const [choice, setChoice] = useState<ChainChoice>("you");

  const hunt = view.hunt;
  const huntId = hunt === null ? null : hunt.id;
  const chainView = choice === "chain" && hunt !== null;
  const flight = flightOf(view);
  const readings = readingsOf(hunt?.digs ?? []);
  const count = readings.length === 0 ? null : candidateCount(readings);
  const readingsKey = readings.map((reading) => `${reading.square}:${reading.clue}`).join(",");
  const candidates = useMemo(() => new Set(candidatesAfter(readings)), [readingsKey]);
  const dug = useMemo(() => new Set((hunt?.digs ?? []).flatMap((dig) => (dig.square === null ? [] : [dig.square]))), [hunt]);
  // In the chain view the board is not the player's to pick from: the view shows what the chain holds, not the game.
  const canPick = (view.phase === "digging" || view.phase === "needs-square") && hunt !== null && hunt.digs.length < SHOVELS && !chainView;

  // Runs before setView below, so the view is drawn the way the chain view wants it.
  useEffect(() => {
    director?.setChain(chainView);
  }, [director, chainView]);

  useEffect(() => {
    director?.setView(view);
  });

  // A new hunt always opens on what the player sees.
  useEffect(() => {
    setChoice("you");
  }, [huntId]);

  const ring = useFlightRing(stage, flight);

  // A hunt that has just started shows its number for a moment, then the banner says the treasure is buried.
  const previous = useRef<GameView | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = view;
    const ticked = tickStartClock(startClock.current, before, view, viewTime ?? performance.now());
    startClock.current = ticked.clock;
    if (before === null || director === null) return;
    if (before.phase === "starting" && before.hunt === null && hunt !== null) {
      const measure = startTime ? ticked.measure : null;
      setWaited(measure);
      setStartedId(hunt.id);
      setTimeout(() => setStartedId(null), STARTED_CARD_MS);
      setTimeout(() => setBuried(true), BURIED_BANNER_FROM_MS);
      setTimeout(() => setBuried(false), BURIED_BANNER_FROM_MS + (measure === null ? BURIED_BANNER_MS : BURIED_WITH_WAIT_MS));
    }
  });

  const clueCard = useClueCard(stage, hunt);
  const picker = usePicker(stage, { canPick, dug, onDig: actions.dig });
  const { selected } = picker;
  const selectedRuledOut = selected >= 0 && !candidates.has(selected);

  const phase = view.phase;
  const banner = bannerFor(view, actions, buried, waited);
  const hitSquare = hunt !== null && hunt.hitIndex !== null ? (hunt.digs[hunt.hitIndex]?.square ?? -1) : -1;
  // The square whose ring, chest or clue card is on show: the banner must not cover it.
  let focusSquare = -1;
  if (phase === "busy" || phase === "padding") focusSquare = flight?.square ?? -1;
  else if (phase === "digging") focusSquare = clueCard?.square ?? -1;
  else if (phase === "finishing" || phase === "finished") focusSquare = hitSquare;

  const slots = useBannerSlot(stage, { phase, focusSquare, bannerKey: banner === null ? null : banner.key, chainView });
  const slot = slots.slot;
  const stageNow = flight !== null && flight.stage >= 0 ? STAGES[flight.stage] : null;
  const statusLine = flight === null ? null : stageNow === null ? "Next shovel in a moment" : stageNow.line;
  const statusSub = stageNow === null ? null : stageNow.sub;
  const showCard = hunt === null || startedId !== null;
  const hudLive = hunt !== null;

  return (
    <div ref={stage.rootRef} className="pl-root" data-lenis-prevent data-phase={phase} data-layout={layout ?? ""} data-selected={selected >= 0 ? squareName(selected) : ""}>
      <StageCanvas stage={stage} picker={picker} ruledOut={selectedRuledOut} ring={ring} clueCard={clueCard} chainView={chainView} onRest={slots.decideSlot} />

      <div className="pl-hud">
        <div className="pl-topbar">
          <TopLeft view={view} choice={choice} onChoice={setChoice} />
          <div className="pl-topright">
            {sounds !== null && (
              <button type="button" className="pl-sound" aria-pressed={!muted} aria-label={muted ? "Turn sound on" : "Turn sound off"} onClick={stage.toggleSound}>
                <SpeakerIcon muted={muted} />
              </button>
            )}
            <BalanceChip view={view} actions={actions} />
            <PlayerChip view={view} actions={actions} where="top" />
          </div>
        </div>

        <div ref={stage.sheetRef} className="pl-sheet">
          {hudLive && <ChainToggle value={choice} onChange={setChoice} where="sheet" />}
          {chainView && <ChainCaption huntId={hunt?.id ?? null} />}
          <div ref={slots.topSlotRef} className="pl-banner-slot" data-slot="top">
            <AnimatePresence mode="wait" custom={{ slot: "top", moved: slots.moved, reduced: isReduced }}>
              {banner !== null && slot === "top" && <Banner key={banner.key} banner={banner} motion={{ slot: "top", moved: slots.moved, reduced: isReduced }} />}
            </AnimatePresence>
          </div>

          <div className="pl-card-pos">
            <AnimatePresence mode="wait">
              {showCard && (
                <CardMotion key={cardKey(phase, startedId !== null)} reduced={isReduced}>
                  <PhaseCard view={view} actions={actions} startedId={startedId} />
                </CardMotion>
              )}
            </AnimatePresence>
          </div>

          <div className="pl-bottom-centre" data-claims={view.pendingClaims.length > 0 ? "yes" : "no"}>
            <div className="pl-banner-slot" data-slot="bottom">
              <AnimatePresence mode="wait" custom={{ slot: "bottom", moved: slots.moved, reduced: isReduced }}>
                {banner !== null && slot === "bottom" && <Banner key={banner.key} banner={banner} motion={{ slot: "bottom", moved: slots.moved, reduced: isReduced }} />}
              </AnimatePresence>
            </div>
            {view.pendingClaims.length > 0 && (
              <p className="pl-panel pl-chip pl-claims">
                <span aria-hidden className="pl-spinner" style={{ width: 14, height: 14 }} />
                A waiting payout is being claimed
              </p>
            )}
            {hudLive && <Rack view={view} clock={clock} chain={chainView} reduced={isReduced} />}
            {hudLive && <StatusPanel line={statusLine} sub={statusSub} />}
          </div>

          <div className="pl-row">
            {hudLive && <CounterPanel count={count} reduced={isReduced} chain={chainView} huntId={hunt?.id ?? null} />}
            <div ref={stage.actionRef} className="pl-action">
              {(phase === "digging" || phase === "needs-square") && hunt !== null && (
                <div className="pl-panel pl-action-panel">
                  {hunt.canStop && (
                    <button type="button" className="btn btn-small btn-ghost pl-stop" onClick={actions.stop}>
                      Stop digging
                    </button>
                  )}
                  {selected >= 0 ? (
                    <button type="button" className="btn btn-large pl-dig" onClick={picker.digSelected}>
                      {`Dig ${squareName(selected)}`}
                    </button>
                  ) : (
                    <p className="pl-action-hint">{chainView ? CHAIN_VIEW.digHint : "Tap a square to dig"}</p>
                  )}
                </div>
              )}
              {phase === "finished" && <ResultCard view={view} actions={actions} reduced={isReduced} />}
            </div>
          </div>

          <PlayerChip view={view} actions={actions} where="sheet" />
        </div>

        {hudLive && <Ladder view={view} />}

        <button type="button" className="pl-reset" aria-label="Reset view" title="Reset view" onClick={stage.resetView}>
          <CompassIcon size={20} />
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {selected >= 0 ? `${squareName(selected)} selected` : ""}
      </span>
    </div>
  );
}
