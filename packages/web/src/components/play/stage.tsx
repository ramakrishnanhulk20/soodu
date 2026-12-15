"use client";

import { AnimatePresence } from "motion/react";
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SceneLoader } from "@/components/hero/SceneLoader";
import { type Layout, QUALITY } from "@/components/island/constants";
import { FrameBus } from "@/lib/frameBus";
import type { GameView } from "@/lib/game/machine";
import { PlayCamera, PLAY_AZIMUTH, PLAY_POLAR_NARROW, PLAY_POLAR_WIDE, playFraming, WIDTH_SHARE } from "./camera";
import { type BannerSlot, ClueCardView, type ClueCardData, useTimedState } from "./Cards";
import { PlayDirector } from "./director";
import type { Flight } from "./flight";
import { type AnchorElements, PlayScene, type PickControl } from "./PlayScene";
import { pageSounds } from "./sound";
import { squareName } from "./squareName";
import { StageClock, StageRing } from "./StageRing";

const CLUE_CARD_MS = 3200;
const RING_FADE_MS = 200;
const FIRST_KEY_SQUARE = 119;
/** The visitor's own choice to mute, kept in this browser. */
const SOUND_KEY = "soodu:sound";
const BANNER_HEIGHT_GUESS = 100;
// A banner moves to the bottom slot when the square it should not hide is within this many pixels of the top slot.
const BANNER_CLEARANCE_PX = 40;
const MOVE_FLAG_MS = 700;
// The space the HUD takes at the top and bottom of the board, so the board sits in what is left.
const WIDE_INSETS = { top: 64, bottom: 192 };
const NARROW_INSETS = { top: 56, bottom: 8 };

function layoutFor(width: number): Layout {
  if (width < 1024) return "mobile";
  if (width < 1280) return "laptop";
  return "desktop";
}

function arrowStep(key: string): [number, number] | null {
  if (key === "ArrowLeft") return [-1, 0];
  if (key === "ArrowRight") return [1, 0];
  if (key === "ArrowUp") return [0, -1];
  if (key === "ArrowDown") return [0, 1];
  return null;
}

/**
 * The board a game screen stands on: the island scene's director and camera, the page's layout and motion
 * setting, the sound, and the elements the HUD measures itself against. The solo screen and the shared island's
 * screen both build on it, so the board behaves the same under both.
 */
export function useStage(sound: boolean) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const actionRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [tabVisible, setTabVisible] = useState(true);
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const bus = useMemo(() => new FrameBus(), []);
  const clock = useMemo(() => new StageClock(), []);
  const anchors = useRef<AnchorElements>({ select: null, ring: null, clue: null, clueSquare: -1, clueKey: "", project: null });
  const director = useMemo(() => (reduced === null ? null : new PlayDirector(reduced)), [reduced]);
  const polar = layout === "mobile" ? PLAY_POLAR_NARROW : PLAY_POLAR_WIDE;
  const camera = useMemo(() => (reduced === null ? null : new PlayCamera(reduced, polar)), [reduced, polar]);
  const sounds = useMemo(() => (sound ? pageSounds() : null), [sound]);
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

  const share = layout === "mobile" ? WIDTH_SHARE.narrow : WIDTH_SHARE.wide;
  const insets = layout === "mobile" ? NARROW_INSETS : WIDE_INSETS;
  const framing = useMemo(
    () => (size && size.width > 0 && size.height > 0 ? playFraming(size.width, size.height, share, polar, insets.top, insets.bottom) : null),
    [size, share, polar, insets.top, insets.bottom],
  );
  const viewOffset = useMemo(() => (framing ? { x: 0, y: framing.offsetY } : undefined), [framing]);
  const playView = useMemo(() => ({ polar, azimuth: PLAY_AZIMUTH }), [polar]);
  const onReady = useCallback(() => setReady(true), []);
  const resetView = useCallback(() => {
    camera?.reset();
    director?.wake?.();
  }, [camera, director]);

  return {
    rootRef,
    stageRef,
    actionRef,
    sheetRef,
    reduced: reduced === true,
    layout,
    tabVisible,
    ready,
    bus,
    clock,
    anchors,
    director,
    camera,
    sounds,
    muted,
    toggleSound,
    framing,
    viewOffset,
    playView,
    onReady,
    resetView,
  };
}

export type Stage = ReturnType<typeof useStage>;

/** The ring on the dig in flight. It stays 200ms after the clue opens, fading, then goes. */
export function useFlightRing(stage: Stage, flight: Flight | null): { shown: boolean; fading: boolean } {
  const { clock, director } = stage;
  const flightKey = flight === null ? "" : `${flight.index}:${flight.square}`;
  const [ringFading, setRingFading] = useState(false);

  useEffect(() => {
    if (flight === null) {
      clock.clear();
      return;
    }
    clock.update(flightKey, flight.stage, performance.now());
  });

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

  return { shown: flight !== null || ringFading, fading: flight === null };
}

/** The card that hangs on a square for a few seconds when its clue has just opened. */
export function useClueCard(stage: Stage, hunt: GameView["hunt"]): ClueCardData | null {
  const [clueCard, showClueCard] = useTimedState<ClueCardData>();
  const previous = useRef<GameView["hunt"] | undefined>(undefined);

  useEffect(() => {
    const before = previous.current;
    previous.current = hunt;
    if (before === undefined || stage.director === null) return;
    if (hunt === null || before === null || before.id !== hunt.id) return;
    for (const dig of hunt.digs) {
      const was = before.digs.find((entry) => entry.index === dig.index);
      if (was === undefined || was.clue !== null || dig.clue === null || dig.square === null) continue;
      stage.anchors.current.clueSquare = dig.square;
      stage.anchors.current.clueKey = `${hunt.id}:${dig.index}`;
      showClueCard({ key: `${hunt.id}:${dig.index}`, square: dig.square, clue: dig.clue, unpaid: dig.clue === 7 }, CLUE_CARD_MS);
    }
  });

  return clueCard;
}

/** Picking a square: a tap selects it, a second tap or Enter digs it, the arrow keys move over the squares not yet dug. */
export function usePicker(stage: Stage, { canPick, dug, onDig }: { canPick: boolean; dug: ReadonlySet<number>; onDig: (square: number) => void }) {
  const { director, sounds } = stage;
  const [selected, setSelected] = useState(-1);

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
          onDig(square);
          select(-1);
        } else select(square);
      },
    };
  });

  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") select(-1);
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [select]);

  const digSelected = () => {
    onDig(selected);
    select(-1);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!canPick) return;
    if (event.key === "Enter" && selected >= 0) {
      event.preventDefault();
      digSelected();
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

  return { selected, canPick, control, onKeyDown, digSelected };
}

export type Picker = ReturnType<typeof usePicker>;

/**
 * Which slot the banner takes. It moves to the bottom slot when the square on show, the one with the ring, the chest
 * or the clue card, would sit under the top slot. Decided when the phase, that square or the banner changes, and when
 * the camera comes to rest, never every frame.
 */
export function useBannerSlot(
  stage: Stage,
  { phase, focusSquare, bannerKey, chainView }: { phase: string; focusSquare: number; bannerKey: string | null; chainView: boolean },
) {
  const { anchors, rootRef, layout } = stage;
  const topSlotRef = useRef<HTMLDivElement>(null);
  const shownBanner = useRef<string | null>(null);
  const focusRef = useRef(-1);
  const layoutRef = useRef<Layout | null>(null);
  const chainRef = useRef(chainView);
  const lastBannerHeight = useRef(BANNER_HEIGHT_GUESS);
  const [slotState, setSlotState] = useState<{ slot: BannerSlot; moved: boolean }>({ slot: "top", moved: false });
  chainRef.current = chainView;
  focusRef.current = focusSquare;
  layoutRef.current = layout;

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
  }, [anchors, rootRef]);

  const decideSlot = useCallback(() => {
    const wanted = wantedSlot();
    setSlotState((prev) => (prev.slot === wanted ? prev : { slot: wanted, moved: shownBanner.current !== null }));
  }, [wantedSlot]);

  useLayoutEffect(() => {
    const wanted = wantedSlot();
    setSlotState((prev) => (prev.slot === wanted ? prev : { slot: wanted, moved: bannerKey !== null && bannerKey === shownBanner.current }));
    shownBanner.current = bannerKey;
  }, [phase, focusSquare, bannerKey, layout, chainView, wantedSlot]);

  useEffect(() => {
    if (!slotState.moved) return;
    const timer = setTimeout(() => setSlotState((prev) => ({ ...prev, moved: false })), MOVE_FLAG_MS);
    return () => clearTimeout(timer);
  }, [slotState.moved, slotState.slot]);

  const slot: BannerSlot = layout === "mobile" ? "top" : slotState.slot;
  return { slot, moved: slotState.moved, topSlotRef, decideSlot };
}

interface StageCanvasProps {
  stage: Stage;
  picker: Picker;
  /** The selected square is one the clues have already ruled out. */
  ruledOut: boolean;
  ring: { shown: boolean; fading: boolean };
  clueCard: ClueCardData | null;
  chainView: boolean;
  /** The camera has stopped after moving. */
  onRest: () => void;
  /** What a clue card says for a dig whose fee did not count. */
  unpaidText?: string;
}

/** The island with the board on it, and the three labels that hang on its squares: the dig button, the ring and the clue card. */
export function StageCanvas({ stage, picker, ruledOut, ring, clueCard, chainView, onRest, unpaidText }: StageCanvasProps) {
  const { director, camera, layout, framing, anchors } = stage;
  const onDrag = useCallback(() => {}, []);
  const canShow = director !== null && camera !== null && layout !== null && framing !== null;
  const ringSize = layout === "mobile" ? 40 : 56;
  const { selected } = picker;

  return (
    <div ref={stage.stageRef} className="pl-stage" data-ready={stage.ready ? "yes" : "no"}>
      <div
        className="pl-canvas"
        tabIndex={0}
        role="application"
        aria-label="The island board. Use the arrow keys to move over the squares and Enter to dig."
        onKeyDown={picker.onKeyDown}
      >
        {canShow && (
          <SceneLoader
            key={layout}
            bus={stage.bus}
            clock={director}
            layout={layout}
            frame={null}
            reduced={stage.reduced}
            active={stage.tabVisible}
            distance={framing.distance}
            playView={stage.playView}
            viewOffset={stage.viewOffset}
            sway={false}
            tileLook={director.look}
            adjustTiles={director.adjustTiles}
            cameraOverride={camera}
            onReady={stage.onReady}
            onDrag={onDrag}
            fallback={
              <p className="pl-no-scene" role="alert">
                The island could not start. It is drawn in 3D and needs WebGL, which this browser has switched off. Turn on hardware acceleration, or open the game in
                another browser.
              </p>
            }
          >
            <PlayScene director={director} control={picker.control} anchors={anchors} puffCount={QUALITY[layout].puffCount} onRest={onRest} />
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
          {selected >= 0 && picker.canPick && (
            <div className="pl-anchor-in pl-select-in">
              <button type="button" className="btn btn-small" onClick={picker.digSelected}>
                {`Dig ${squareName(selected)}`}
              </button>
              {ruledOut && <span className="pl-select-hint">The treasure can't be here.</span>}
            </div>
          )}
        </div>
        <div
          className="pl-anchor"
          ref={(element) => {
            anchors.current.ring = element;
          }}
        >
          {ring.shown ? (
            <div className="pl-anchor-in pl-ring-in" data-fading={ring.fading ? "yes" : "no"}>
              <StageRing clock={stage.clock} size={ringSize} />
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
            <AnimatePresence>{clueCard !== null && !chainView && <ClueCardView key={clueCard.key} card={clueCard} reduced={stage.reduced} unpaidText={unpaidText} />}</AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
}
