import { Color } from "three";
import { HEAT, SAND, SAND_DARK } from "@/components/island/constants";
import type { TileLook } from "@/components/island/Tiles";
import { HEAT_COLORS } from "@/components/island/tileModel";
import { easeInOutCubic, lerp } from "@/lib/ease";
import { type GameView, HIT_CLUE, UNPAID_CLUE } from "@/lib/game/machine";
import { column, SQUARES } from "@/lib/heat";
import type { HeroHunt } from "@/lib/replays";
import type { SceneClock } from "@/lib/replayClock";
import { Track } from "@/lib/tracks";
import { BAND_DELAY, BAND_FADE_MS, type Frame, type HuntPlan, planFromSchedule, stepOf } from "@/lib/timeline";
import { flightOf, type Flight, type Reading, readingsOf } from "./flight";
import type { SoundName } from "./sound";

/** A landing time far enough in the past that the band, the dip and the chest are all fully settled. */
export const SETTLED_MS = -1_000_000;
/** The ring fades over this long when a clue opens, and the band starts when it is gone. */
const RING_FADE_MS = 200;
const SHOVEL_FADE_MS = 200;
/** In reduced motion every band and ruling out finishes in about this long. */
const REDUCED_FADE_MS = 200;
const REDUCED_SPAN_MS = 450 + 30 * 20;
export const BURY_DROP_MS = 700;
export const BURY_SINK_MS = 900;
const SHIMMER_AT_MS = BURY_DROP_MS + BURY_SINK_MS + 50;
const RULED_OUT_MS = 400;
const SHIMMER_PEAK = 0.3;
const SHIMMER_PULSE_MS = 300;
const SHIMMER_SWEEP_MS = 500;
/** The board takes this long to go plain sand and to come back, whether or not motion is reduced. */
const CHAIN_FADE_MS = 400;
/** After the board comes back, the chest rises on its own clock for this long before the real plan takes over. */
const CHEST_BACK_MS = 1800;

const CREAM = new Color("#FFF3E3");
const MAUVE = new Color("#B9A8D6");

const linear = (t: number): number => t;

/** Where the 2D labels hang: each is a square, or -1 for hidden. The scene moves the elements to it each frame. The clue card keeps its own square, since it outlives the dig. */
export interface Anchors {
  select: number;
  ring: number;
}

export interface ShovelState {
  square: number;
  since: number;
  opacity: Track;
}

function planFor(id: number, readings: readonly Reading[], landings: number[], reduced: boolean): HuntPlan {
  const digs = readings.map((reading) => ({ square: reading.square, clue: reading.clue, squareHandle: "", clueHandle: "" }));
  const hit = digs.findIndex((dig) => dig.clue === HIT_CLUE);
  // The treasure is secret until a hit opens, so it is the hit square or, with no hit yet, a stand-in nothing reads.
  const hunt: HeroHunt = {
    id,
    finishBlock: 0,
    treasure: hit === -1 ? 0 : digs[hit].square,
    winnings: 0,
    firstHitIndex: hit === -1 ? null : hit,
    confirmReveal: "",
    digs,
  };
  // No end and no exit: the board stays as the last clue left it, and the chest stays open after a hit.
  const plan = planFromSchedule(hunt, landings, Infinity, Infinity);
  if (reduced && plan.hitIndex !== null) plan.hitStart = SETTLED_MS;
  return plan;
}

let latest: PlayDirector | null = null;

/** The director of the screen now mounted, for the lab review pages to read what the board is showing. */
export function latestDirector(): PlayDirector | null {
  return latest;
}

/**
 * The play screen's director. It is the scene's clock, built from the game view and nothing else: every change
 * it makes to the island is a response to a view that just arrived. It holds the plan the tiles and the chest
 * draw from, the looping shovel of the dig in flight, and the buried cube.
 */
export class PlayDirector implements SceneClock {
  now = 0;
  plan: HuntPlan;
  readings: Reading[] = [];
  readonly look: TileLook = { hovered: -1, selected: -1, dipped: new Uint8Array(SQUARES) };
  readonly anchors: Anchors = { select: -1, ring: -1 };
  readonly shovel: ShovelState = { square: -1, since: 0, opacity: new Track(0) };
  flight: Flight | null = null;
  buryAt = Infinity;
  /** The colour and glow of every square as last drawn, four numbers each. It is the tiles' own buffer, not a copy. */
  colours: Float32Array | null = null;
  // Set by the scene. With reduced motion the scene only draws when asked.
  wake: (() => void) | null = null;
  /** Set by the screen when sound is on. Called at the moments worth hearing, never for the first view of a page. */
  sound: ((name: SoundName, level?: number) => void) | null = null;
  private readonly landings = new Map<number, number>();
  /** When each dug square's hole starts to open. One entry per distinct square, so a padding re-dig adds none. */
  readonly holes = new Map<number, number>();
  private readonly mauve = new Uint8Array(SQUARES);
  /** 1 for every square dug so far, whatever the view: the holes follow it, the tile dips follow it unless the chain view is on. */
  private readonly dugNow = new Uint8Array(SQUARES);
  private readonly flat = new Uint8Array(SQUARES);
  private readonly chainMix = new Track(0);
  private chainOn = false;
  private chainSince = -Infinity;
  private chainPending = false;
  private chestCache: { base: HuntPlan; away: boolean; since: number; plan: HuntPlan } | null = null;
  /** For each square, the index in the plan of the dig that opened it, or -1 when it has not been dug with a known clue. */
  private readonly dugAt = new Int16Array(SQUARES).fill(-1);
  private unpaid = false;
  private huntId: bigint | null = null;
  private phase: GameView["phase"] | null = null;
  private huntWas: bigint | null = null;
  private seen = false;
  private warpFrom = Infinity;
  private pulse: ReturnType<typeof setInterval> | null = null;

  constructor(readonly reduced: boolean) {
    this.plan = planFor(0, [], [], reduced);
    latest = this;
  }

  setView(view: GameView): void {
    const first = !this.seen;
    this.seen = true;
    const hunt = view.hunt;
    const id = hunt === null ? null : hunt.id;
    if (id !== this.huntId) this.resetHunt(id);

    const digs = hunt === null ? [] : hunt.digs;
    this.dugNow.fill(0);
    this.mauve.fill(0);
    this.unpaid = false;
    for (const dig of digs) {
      if (dig.square === null || (dig.clue === null && dig.status !== "sealed")) continue;
      this.dugNow[dig.square] = 1;
      if (dig.clue === UNPAID_CLUE) {
        this.mauve[dig.square] = 1;
        this.unpaid = true;
      }
    }

    this.look.dipped.set(this.chainOn ? this.flat : this.dugNow);

    const readings = readingsOf(digs);
    const fresh = readings.filter((reading) => !this.landings.has(reading.square));
    if (fresh.length > 0) {
      for (const reading of fresh) {
        let landing = SETTLED_MS;
        if (!first) landing = this.reduced ? this.now - BAND_DELAY : this.now - BAND_DELAY + RING_FADE_MS;
        this.landings.set(reading.square, landing);
      }
      if (!first && this.reduced) {
        this.warpFrom = this.now;
        this.keepDrawing(REDUCED_FADE_MS * 3);
      }
      if (!first) {
        const heard = fresh[fresh.length - 1]!;
        this.sound?.(heard.clue === HIT_CLUE ? "found" : "clue", heard.clue);
      }
    }
    if (fresh.length > 0 || readings.length !== this.readings.length) {
      this.readings = readings;
      this.plan = planFor(
        hunt === null ? 0 : Number(hunt.id),
        readings,
        readings.map((reading) => this.landings.get(reading.square) ?? SETTLED_MS),
        this.reduced,
      );
      this.dugAt.fill(-1);
      this.plan.hunt.digs.forEach((dig, k) => {
        this.dugAt[dig.square] = k;
      });
    }

    // A hole opens when its dig lands, with the dip; with reduced motion, or on a view seen for the first time, at once.
    for (let square = 0; square < SQUARES; square++) {
      if (this.dugNow[square] !== 1 || this.holes.has(square)) continue;
      this.holes.set(square, first || this.reduced ? SETTLED_MS : (this.landings.get(square) ?? this.now));
    }

    this.followFlight(flightOf(view), first);

    if (!first && this.phase === "starting" && this.huntWas === null && hunt !== null) {
      this.buryAt = this.now;
      this.sound?.("bury");
      if (this.reduced) this.keepDrawing(900);
    }
    this.phase = view.phase;
    this.huntWas = hunt === null ? null : hunt.id;
    this.wake?.();
  }

  advance(deltaMs: number): void {
    // A long gap, such as a tab coming back, must not skip whole animations.
    this.now += Math.min(deltaMs, 100);
    // The chain view's fade starts on the first frame drawn after the switch. With reduced motion the clock stands
    // still between draws, so starting it at the click would skip the first 100ms of the fade.
    if (this.chainPending) {
      this.chainPending = false;
      this.chainSince = this.time();
      this.chainMix.glide(this.chainOn ? 1 : 0, this.now, CHAIN_FADE_MS, 0, easeInOutCubic);
    }
  }

  frame(): Frame {
    // The hero's shovel and puff stay hidden when this is set. The play screen draws its own looping shovel.
    return { plan: this.chestPlan(), huntIndex: 0, t: this.time(), exit: 0, reduced: true };
  }

  private time(): number {
    let t = this.now;
    if (this.reduced && t > this.warpFrom) t = this.warpFrom + (t - this.warpFrom) * (REDUCED_SPAN_MS / REDUCED_FADE_MS);
    return t;
  }

  /**
   * The chest follows the plan's own hit and exit times. In the chain view it is sent home through the exit: it closes
   * and sinks. When the board comes back it rises again from that moment. With reduced motion it only goes and returns.
   * The copy is kept between frames so the tiles do not rebuild their model every frame.
   */
  private chestPlan(): HuntPlan {
    const plan = this.plan;
    if (plan.hitIndex === null || this.chainSince === -Infinity) return plan;
    const away = this.chainOn;
    if (!away && (this.reduced || this.time() - this.chainSince > CHEST_BACK_MS)) return plan;
    const cached = this.chestCache;
    if (cached !== null && cached.base === plan && cached.away === away && cached.since === this.chainSince) return cached.plan;
    let copy: HuntPlan;
    if (!away) copy = { ...plan, hitStart: this.chainSince };
    else if (this.reduced) copy = { ...plan, hitStart: Infinity };
    else copy = { ...plan, exitStart: this.chainSince };
    this.chestCache = { base: plan, away, since: this.chainSince, plan: copy };
    return copy;
  }

  /** How far the board has gone to plain sand, 0 to 1. The hole discs fade with it. */
  chainShare(): number {
    return this.chainMix.at(this.now);
  }

  /** Where the buried cube is in its drop and sink, or null when it is not on screen. */
  buryAge(): number | null {
    const age = this.now - this.buryAt;
    return age >= 0 && age < BURY_DROP_MS + BURY_SINK_MS ? age : null;
  }

  /**
   * The play board's colours, laid over what the hero's tile model gave: a dug square takes its own clue colour, a
   * square the clues have ruled out goes dark whatever band covers it, and what is left, the squares the counter
   * counts, keeps the latest band. Then the unpaid mauve, the shimmer after the burying and the hover glow.
   */
  readonly adjustTiles = (_frame: Frame, out: Float32Array): void => {
    this.colours = out;
    const plan = this.plan;
    if (!this.unpaid) {
      const fadeIn = this.reduced ? REDUCED_FADE_MS : BAND_FADE_MS;
      const fadeOut = this.reduced ? REDUCED_FADE_MS : RULED_OUT_MS;
      for (let square = 0; square < SQUARES; square++) {
        const at = square * 4;
        const dug = this.dugAt[square];
        if (dug >= 0) {
          const progress = easeInOutCubic((this.now - stepOf(plan, dug)) / fadeIn);
          if (progress <= 0) continue;
          const clue = plan.hunt.digs[dug].clue;
          const heat = HEAT_COLORS[clue];
          out[at] = lerp(out[at], heat.r, progress);
          out[at + 1] = lerp(out[at + 1], heat.g, progress);
          out[at + 2] = lerp(out[at + 2], heat.b, progress);
          out[at + 3] = lerp(out[at + 3], HEAT[clue].emissive, progress);
        } else if (plan.elimStep[square] >= 0) {
          const progress = easeInOutCubic((this.now - stepOf(plan, plan.elimStep[square])) / fadeOut);
          if (progress <= 0) continue;
          out[at] = lerp(out[at], SAND_DARK.r, progress);
          out[at + 1] = lerp(out[at + 1], SAND_DARK.g, progress);
          out[at + 2] = lerp(out[at + 2], SAND_DARK.b, progress);
          out[at + 3] = lerp(out[at + 3], 0, progress);
        }
      }
    }

    for (let square = 0; square < SQUARES; square++) {
      if (this.mauve[square] !== 1) continue;
      const at = square * 4;
      out[at] = MAUVE.r;
      out[at + 1] = MAUVE.g;
      out[at + 2] = MAUVE.b;
      out[at + 3] = 0.2;
    }

    const shimmer = this.now - this.buryAt - SHIMMER_AT_MS;
    if (!this.reduced && shimmer > 0 && shimmer < SHIMMER_SWEEP_MS + SHIMMER_PULSE_MS) {
      for (let square = 0; square < SQUARES; square++) {
        const local = (shimmer - (column(square) / 15) * SHIMMER_SWEEP_MS) / SHIMMER_PULSE_MS;
        if (local > 0 && local < 1) out[square * 4 + 3] += SHIMMER_PEAK * Math.sin(Math.PI * local);
      }
    }

    const hovered = this.look.hovered;
    if (hovered >= 0) {
      const at = hovered * 4;
      out[at] += (CREAM.r - out[at]) * 0.35;
      out[at + 1] += (CREAM.g - out[at + 1]) * 0.35;
      out[at + 2] += (CREAM.b - out[at + 2]) * 0.35;
      out[at + 3] = Math.max(out[at + 3], 0.25);
    }

    const plain = this.chainMix.at(this.now);
    if (plain > 0) {
      for (let square = 0; square < SQUARES; square++) {
        const at = square * 4;
        out[at] = lerp(out[at], SAND.r, plain);
        out[at + 1] = lerp(out[at + 1], SAND.g, plain);
        out[at + 2] = lerp(out[at + 2], SAND.b, plain);
        out[at + 3] = lerp(out[at + 3], 0, plain);
      }
    }
  };

  setHover(square: number): void {
    if (this.look.hovered === square) return;
    this.look.hovered = square;
    this.wake?.();
  }

  /** The chain view: the board goes plain sand, nothing can be picked, no square stays dipped, and the chest goes. */
  setChain(on: boolean): void {
    if (on === this.chainOn) return;
    this.chainOn = on;
    this.chainPending = true;
    this.look.dipped.set(on ? this.flat : this.dugNow);
    this.look.hovered = -1;
    if (this.reduced) this.keepDrawing(CHAIN_FADE_MS + 100);
    this.wake?.();
  }

  setSelected(square: number): void {
    if (this.look.selected === square) return;
    this.look.selected = square;
    this.anchors.select = square;
    this.wake?.();
  }

  private resetHunt(id: bigint | null): void {
    this.huntId = id;
    this.landings.clear();
    this.holes.clear();
    this.dugAt.fill(-1);
    this.readings = [];
    this.plan = planFor(0, [], [], this.reduced);
    this.buryAt = Infinity;
    this.warpFrom = Infinity;
    this.look.hovered = -1;
  }

  private followFlight(next: Flight | null, first: boolean): void {
    const before = this.flight;
    this.flight = next;
    if (next === null) {
      this.shovel.opacity.glide(0, this.now, SHOVEL_FADE_MS, 0, linear);
      return;
    }
    if (before === null || before.square !== next.square || before.index !== next.index) {
      this.shovel.square = next.square;
      this.shovel.since = this.now;
      this.shovel.opacity.snap(0);
      // The player's own digs are heard. The padding digs the site sends for them are not: six of those in a row would only be noise.
      if (!first && !next.padding) this.sound?.("dig");
    }
    // A padding dig runs the same shovel, a little fainter, so it never reads as the player's own pick.
    this.shovel.opacity.glide(next.padding ? 0.6 : 1, this.now, SHOVEL_FADE_MS, 0, linear);
  }

  // With reduced motion the scene only draws when asked, so a fade needs a steady stream of requests while it runs.
  private keepDrawing(ms: number): void {
    if (this.pulse !== null) clearInterval(this.pulse);
    const until = performance.now() + ms;
    this.pulse = setInterval(() => {
      this.wake?.();
      if (performance.now() > until && this.pulse !== null) {
        clearInterval(this.pulse);
        this.pulse = null;
      }
    }, 16);
  }
}
