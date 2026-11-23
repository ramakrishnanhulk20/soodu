"use client";

import { AnimatePresence } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SceneLoader } from "@/components/hero/SceneLoader";
import { type Layout, QUALITY } from "@/components/island/constants";
import { FrameBus } from "@/lib/frameBus";
import { type GameActions, type GameView, SHOVELS } from "@/lib/game/machine";
import { PlayCamera, PLAY_AZIMUTH, PLAY_POLAR_NARROW, PLAY_POLAR_WIDE, playFraming, WIDTH_SHARE } from "./camera";
import { Banner, bannerFor, type BannerSlot, CardMotion, ClueCardView, type ClueCardData, PhaseCard, ResultCard, useTimedState } from "./Cards";
import { ChainToggle, type ChainChoice } from "./ChainToggle";
import { STAGES, CHAIN_VIEW } from "./copy";
import { PlayDirector } from "./director";
import { candidatesAfter } from "@/lib/heat";
import { candidateCount, flightOf, readingsOf } from "./flight";
import { BalanceChip, ChainCaption, CounterPanel, Ladder, PlayerChip, Rack, StatusPanel, TopLeft } from "./Hud";
import { CompassIcon, SpeakerIcon } from "./Icons";
import { type AnchorElements, PlayScene, type PickControl } from "./PlayScene";
import { createSounds } from "./sound";
import { squareName } from "./squareName";
import { StageClock, StageRing } from "./StageRing";
import "@/components/hero/hero-layout.css";
import "./play.css";
import "./textOnMainThread";

const STARTED_CARD_MS = 1200;
const BURIED_BANNER_FROM_MS = 1500;
const BURIED_BANNER_MS = 4000;
const CLUE_CARD_MS = 3200;
const RING_FADE_MS = 200;
const FIRST_KEY_SQUARE = 119;
/** The visitor's own choice to mute, kept in this browser. */
const SOUND_KEY = "soodu:sound";
// The space the HUD takes at the top and bottom of the board, so the board sits in what is left.
const BANNER_HEIGHT_GUESS = 100;
// A banner moves to the bottom slot when the square it should not hide is within this many pixels of the top slot.
const BANNER_CLEARANCE_PX = 40;
const MOVE_FLAG_MS = 700;
const WIDE_INSETS = { top: 64, bottom: 192 };
const NARROW_INSETS = { top: 56, bottom: 8 };

function layoutFor(width: number): Layout {
  if (width < 1024) return "mobile";
  if (width < 1280) return "laptop";
  return "desktop";
}

// Phases that share one card keep it in place while their words change.
function cardKey(phase: GameView["phase"], started: boolean): string {
  if (started || phase === "starting") return "starting";
  if (phase === "ready" || phase === "paused") return "ready";
  return "entry";
}

function arrowStep(key: string): [number, number] | null {
  if (key === "ArrowLeft") return [-1, 0];
  if (key === "ArrowRight") return [1, 0];
  if (key === "ArrowUp") return [0, -1];
  if (key === "ArrowDown") return [0, 1];
  return null;
}

// Once the treasure is found the screen never offers a dig, whatever phase a view claims: the shovels left are the
// engine's padding. Views recorded before the engine said so, and any late view, still render right.
function afterHit(given: GameView): GameView {
  const found = given.hunt !== null && given.hunt.hitIndex !== null;
  return found && (given.phase === "digging" || given.phase === "busy") ? { ...given, phase: "padding" } : given;
}

export function PlayScreen({ view: given, actions, sound = false }: { view: GameView; actions: GameActions; sound?: boolean }) {
  const view = afterHit(given);
  const stageRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [tabVisible, setTabVisible] = useState(true);
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [selected, setSelected] = useState(-1);
  const [startedId, setStartedId] = useState<bigint | null>(null);
  const [buried, setBuried] = useState(false);
  const [ringFading, setRingFading] = useState(false);
  const [choice, setChoice] = useState<ChainChoice>("you");
  const [clueCard, showClueCard] = useTimedState<ClueCardData>();
  const bus = useMemo(() => new FrameBus(), []);
  const clock = useMemo(() => new StageClock(), []);
  const anchors = useRef<AnchorElements>({ select: null, ring: null, clue: null, clueSquare: -1, clueKey: "", project: null });
  const topSlotRef = useRef<HTMLDivElement>(null);
  const shownBanner = useRef<string | null>(null);
  const focusRef = useRef(-1);
  const layoutRef = useRef<Layout | null>(null);
  const lastBannerHeight = useRef(BANNER_HEIGHT_GUESS);
  const [slotState, setSlotState] = useState<{ slot: BannerSlot; moved: boolean }>({ slot: "top", moved: false });
  const director = useMemo(() => (reduced === null ? null : new PlayDirector(reduced)), [reduced]);
  const polar = layout === "mobile" ? PLAY_POLAR_NARROW : PLAY_POLAR_WIDE;
  const camera = useMemo(() => (reduced === null ? null : new PlayCamera(reduced, polar)), [reduced, polar]);
  const sounds = useMemo(() => (sound ? createSounds() : null), [sound]);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    if (sounds === null) return;
    let off = false;
    try {
      off = window.localStorage.getItem(SOUND_KEY) === "off";
    } catch {
      // A browser that blocks site data keeps the default: sound on.
    }
    setMuted(off);
    sounds.setMuted(off);
    // A browser plays no audio until the visitor has touched the page, so the first touch of any kind wakes it.
    const wake = () => sounds.wake();
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      sounds.dispose();
    };
  }, [sounds]);

  useEffect(() => {
    if (director === null) return;
    director.sound = sounds === null ? null : (name, level) => sounds.play(name, level);
  }, [director, sounds]);

  const toggleSound = useCallback(() => {
    if (sounds === null) return;
    const next = !muted;
    setMuted(next);
    sounds.setMuted(next);
    if (!next) sounds.wake();
    try {
      window.localStorage.setItem(SOUND_KEY, next ? "off" : "on");
    } catch {
      // Nothing to keep the choice in: it lasts for this visit.
    }
  }, [sounds, muted]);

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

  useEffect(() => {
    const onVisibility = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const measure = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
    });
    measure.observe(element);
    return () => measure.disconnect();
  }, []);

  // The reset button sits just above whatever the bottom right panel is holding.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const slot = actionRef.current;
    if (!root || !slot) return;
    const measure = () => root.style.setProperty("--action-h", `${slot.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);

  // In the sheet layout the reset button rides 12px above the sheet, however tall the sheet is.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const sheet = sheetRef.current;
    if (!root || !sheet) return;
    const observer = new ResizeObserver(([entry]) => root.style.setProperty("--sheet-h", `${entry.borderBoxSize[0].blockSize}px`));
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);

  const hunt = view.hunt;
  const huntId = hunt === null ? null : hunt.id;
  const chainView = choice === "chain" && hunt !== null;
  const chainRef = useRef(chainView);
  chainRef.current = chainView;
  const flight = flightOf(view);
  const flightKey = flight === null ? "" : `${flight.index}:${flight.square}`;
  const readings = readingsOf(hunt?.digs ?? []);
  const count = readings.length === 0 ? null : candidateCount(readings);
  const readingsKey = readings.map((reading) => `${reading.square}:${reading.clue}`).join(",");
  const candidates = useMemo(() => new Set(candidatesAfter(readings)), [readingsKey]);
  const selectedRuledOut = selected >= 0 && !candidates.has(selected);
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

  useEffect(() => {
    if (flight === null) {
      clock.clear();
      return;
    }
    clock.update(flightKey, flight.stage, performance.now());
  });

  // The ring stays 200ms after the clue opens, fading, then goes.
  useEffect(() => {
    if (director === null) return;
    if (flight !== null) {
      director.anchors.ring = flight.square;
      setRingFading(false);
      return;
    }
    if (director.anchors.ring < 0) return;
    setRingFading(true);
    const timer = setTimeout(() => {
      director.anchors.ring = -1;
      setRingFading(false);
    }, RING_FADE_MS);
    return () => clearTimeout(timer);
    // Only the dig itself matters here, not every new view.
  }, [flightKey, director]);

  // What just changed between the last view and this one: a hunt that just started, or a clue that just opened.
  const previous = useRef<GameView | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = view;
    if (before === null || director === null) return;
    if (before.phase === "starting" && before.hunt === null && hunt !== null) {
      setStartedId(hunt.id);
      setTimeout(() => setStartedId(null), STARTED_CARD_MS);
      setTimeout(() => setBuried(true), BURIED_BANNER_FROM_MS);
      setTimeout(() => setBuried(false), BURIED_BANNER_FROM_MS + BURIED_BANNER_MS);
    }
    if (hunt !== null && before.hunt !== null && before.hunt.id === hunt.id) {
      for (const dig of hunt.digs) {
        const was = before.hunt.digs.find((entry) => entry.index === dig.index);
        if (was === undefined || was.clue !== null || dig.clue === null || dig.square === null) continue;
        anchors.current.clueSquare = dig.square;
        anchors.current.clueKey = `${hunt.id}:${dig.index}`;
        showClueCard({ key: `${hunt.id}:${dig.index}`, square: dig.square, clue: dig.clue, unpaid: dig.clue === 7 }, CLUE_CARD_MS);
      }
    }
  });

  const select = useCallback(
    (square: number) => {
      setSelected(square);
      director?.setSelected(square);
      if (square >= 0) sounds?.play("tap");
    },
    [director, sounds],
  );

  useEffect(() => {
    if (selected >= 0 && (!canPick || dug.has(selected))) select(-1);
  }, [selected, canPick, dug, select]);

  const control = useRef<PickControl>({ enabled: false, isDug: () => false, onPick: () => undefined });
  useEffect(() => {
    control.current = {
      enabled: canPick,
      isDug: (square) => dug.has(square),
      onPick: (square) => {
        if (selected === square) {
          actions.dig(square);
          select(-1);
        } else select(square);
      },
    };
  });

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") select(-1);
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [select]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!canPick) return;
    if (event.key === "Enter" && selected >= 0) {
      event.preventDefault();
      actions.dig(selected);
      select(-1);
      return;
    }
    const step = arrowStep(event.key);
    if (step === null) return;
    event.preventDefault();
    if (selected < 0) {
      select(FIRST_KEY_SQUARE);
      return;
    }
    let column = (selected & 0x0f) + step[0];
    let row = (selected >> 4) + step[1];
    while (column >= 0 && column < 16 && row >= 0 && row < 16 && dug.has(row * 16 + column)) {
      column += step[0];
      row += step[1];
    }
    if (column >= 0 && column < 16 && row >= 0 && row < 16) select(row * 16 + column);
  };

  const share = layout === "mobile" ? WIDTH_SHARE.narrow : WIDTH_SHARE.wide;
  const insets = layout === "mobile" ? NARROW_INSETS : WIDE_INSETS;
  const framing = useMemo(
    () => (size && size.width > 0 && size.height > 0 ? playFraming(size.width, size.height, share, polar, insets.top, insets.bottom) : null),
    [size, share, polar, insets.top, insets.bottom],
  );
  const viewOffset = useMemo(() => (framing ? { x: 0, y: framing.offsetY } : undefined), [framing]);
  const playView = useMemo(() => ({ polar, azimuth: PLAY_AZIMUTH }), [polar]);
  const onReady = useCallback(() => setReady(true), []);
  const onDrag = useCallback(() => {}, []);
  const canShow = director !== null && camera !== null && layout !== null && framing !== null;
  const isReduced = reduced === true;

  const phase = view.phase;
  const banner = bannerFor(view, actions, buried);
  const hitSquare = hunt !== null && hunt.hitIndex !== null ? (hunt.digs[hunt.hitIndex]?.square ?? -1) : -1;
  // The square whose ring, chest or clue card is on show: the banner must not cover it.
  let focusSquare = -1;
  if (phase === "busy" || phase === "padding") focusSquare = flight?.square ?? -1;
  else if (phase === "digging") focusSquare = clueCard?.square ?? -1;
  else if (phase === "finishing" || phase === "finished") focusSquare = hitSquare;
  focusRef.current = focusSquare;
  layoutRef.current = layout;

  // The banner takes the bottom slot when the focus square would sit under the top slot. Decided when the phase, the
  // focus square or the banner changes, and when the camera comes to rest, never every frame.
  const wantedSlot = useCallback((): BannerSlot => {
    const top = topSlotRef.current;
    const project = anchors.current.project;
    const square = focusRef.current;
    // The chain view hides the board, so there is no square to keep clear, and the bottom slot would meet its caption.
    if (layoutRef.current === "mobile" || chainRef.current || top === null || project === null || square < 0) return "top";
    const point = project(square);
    if (point === null) return "top";
    const box = top.getBoundingClientRect();
    const measured = rootRef.current?.querySelector<HTMLElement>(".pl-banner")?.offsetHeight ?? 0;
    if (measured > 0) lastBannerHeight.current = measured;
    const inside =
      point.x >= box.left - BANNER_CLEARANCE_PX &&
      point.x <= box.right + BANNER_CLEARANCE_PX &&
      point.y >= box.top - BANNER_CLEARANCE_PX &&
      point.y <= box.top + lastBannerHeight.current + BANNER_CLEARANCE_PX;
    return inside ? "bottom" : "top";
  }, []);

  const decideSlot = useCallback(() => {
    const wanted = wantedSlot();
    setSlotState((prev) => (prev.slot === wanted ? prev : { slot: wanted, moved: shownBanner.current !== null }));
  }, [wantedSlot]);

  useLayoutEffect(() => {
    const wanted = wantedSlot();
    const key = banner === null ? null : banner.key;
    setSlotState((prev) => (prev.slot === wanted ? prev : { slot: wanted, moved: key !== null && key === shownBanner.current }));
    shownBanner.current = key;
    // Only a change of phase, focus or banner decides; the banner object itself is new on every render.
  }, [phase, focusSquare, banner?.key, layout, chainView, wantedSlot]);

  useEffect(() => {
    if (!slotState.moved) return;
    const timer = setTimeout(() => setSlotState((prev) => ({ ...prev, moved: false })), MOVE_FLAG_MS);
    return () => clearTimeout(timer);
  }, [slotState.moved, slotState.slot]);
  const slot: BannerSlot = layout === "mobile" ? "top" : slotState.slot;
  const stage = flight !== null && flight.stage >= 0 ? STAGES[flight.stage] : null;
  const statusLine = flight === null ? null : stage === null ? "Next shovel in a moment" : stage.line;
  const statusSub = stage === null ? null : stage.sub;
  const showCard = hunt === null || startedId !== null;
  const hudLive = hunt !== null;
  const ringSize = layout === "mobile" ? 40 : 56;

  return (
    <div ref={rootRef} className="pl-root" data-lenis-prevent data-phase={phase} data-layout={layout ?? ""} data-selected={selected >= 0 ? squareName(selected) : ""}>
      <div ref={stageRef} className="pl-stage" data-ready={ready ? "yes" : "no"}>
        <div
          className="pl-canvas"
          tabIndex={0}
          role="application"
          aria-label="The island board. Use the arrow keys to move over the squares and Enter to dig."
          onKeyDown={onKeyDown}
        >
          {canShow && (
            <SceneLoader
              key={layout}
              bus={bus}
              clock={director}
              layout={layout}
              frame={null}
              reduced={isReduced}
              active={tabVisible}
              distance={framing.distance}
              playView={playView}
              viewOffset={viewOffset}
              sway={false}
              tileLook={director.look}
              adjustTiles={director.adjustTiles}
              cameraOverride={camera}
              onReady={onReady}
              onDrag={onDrag}
              fallback={
                <p className="pl-no-scene" role="alert">
                  The island could not start. It is drawn in 3D and needs WebGL, which this browser has switched off. Turn on hardware acceleration, or open the game
                  in another browser.
                </p>
              }
            >
              <PlayScene director={director} control={control} anchors={anchors} puffCount={QUALITY[layout].puffCount} onRest={decideSlot} />
            </SceneLoader>
          )}
        </div>

        <div className="pl-anchors">
          <div
            className="pl-anchor"
            ref={(element) => {
              anchors.current.select = element;
            }}
          >
            {selected >= 0 && canPick && (
              <div className="pl-anchor-in pl-select-in">
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    actions.dig(selected);
                    select(-1);
                  }}
                >
                  {`Dig ${squareName(selected)}`}
                </button>
                {selectedRuledOut && <span className="pl-select-hint">The treasure can't be here.</span>}
              </div>
            )}
          </div>
          <div
            className="pl-anchor"
            ref={(element) => {
              anchors.current.ring = element;
            }}
          >
            {flight !== null || ringFading ? (
              <div className="pl-anchor-in pl-ring-in" data-fading={flight === null ? "yes" : "no"}>
                <StageRing clock={clock} size={ringSize} />
              </div>
            ) : null}
          </div>
          <div
            className="pl-anchor"
            ref={(element) => {
              anchors.current.clue = element;
            }}
          >
            <div className="pl-anchor-in pl-clue-in">
              <AnimatePresence>{clueCard !== null && !chainView && <ClueCardView key={clueCard.key} card={clueCard} reduced={isReduced} />}</AnimatePresence>
            </div>
          </div>
        </div>
      </div>

      <div className="pl-hud">
        <div className="pl-topbar">
          <TopLeft view={view} choice={choice} onChoice={setChoice} />
          <div className="pl-topright">
            {sounds !== null && (
              <button type="button" className="pl-sound" aria-pressed={!muted} aria-label={muted ? "Turn sound on" : "Turn sound off"} onClick={toggleSound}>
                <SpeakerIcon muted={muted} />
              </button>
            )}
            <BalanceChip view={view} actions={actions} />
            <PlayerChip view={view} actions={actions} where="top" />
          </div>
        </div>

        <div ref={sheetRef} className="pl-sheet">
          {hudLive && <ChainToggle value={choice} onChange={setChoice} where="sheet" />}
          {chainView && <ChainCaption huntId={hunt?.id ?? null} />}
          <div ref={topSlotRef} className="pl-banner-slot" data-slot="top">
            <AnimatePresence mode="wait" custom={{ slot: "top", moved: slotState.moved, reduced: isReduced }}>
              {banner !== null && slot === "top" && <Banner key={banner.key} banner={banner} motion={{ slot: "top", moved: slotState.moved, reduced: isReduced }} />}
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
              <AnimatePresence mode="wait" custom={{ slot: "bottom", moved: slotState.moved, reduced: isReduced }}>
                {banner !== null && slot === "bottom" && <Banner key={banner.key} banner={banner} motion={{ slot: "bottom", moved: slotState.moved, reduced: isReduced }} />}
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
            <div ref={actionRef} className="pl-action">
              {(phase === "digging" || phase === "needs-square") && hunt !== null && (
                <div className="pl-panel pl-action-panel">
                  {hunt.canStop && (
                    <button type="button" className="btn btn-small btn-ghost pl-stop" onClick={actions.stop}>
                      Stop digging
                    </button>
                  )}
                  {selected >= 0 ? (
                    <button
                      type="button"
                      className="btn btn-large pl-dig"
                      onClick={() => {
                        actions.dig(selected);
                        select(-1);
                      }}
                    >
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

        <button
          type="button"
          className="pl-reset"
          aria-label="Reset view"
          title="Reset view"
          onClick={() => {
            camera?.reset();
            director?.wake?.();
          }}
        >
          <CompassIcon size={20} />
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {selected >= 0 ? `${squareName(selected)} selected` : ""}
      </span>
    </div>
  );
}
