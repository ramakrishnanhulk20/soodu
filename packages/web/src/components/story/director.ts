import { easeInCubic, easeOutCubic } from "@/components/island/motion";
import { easeInOutCubic, easeOutBack, easeOutBounce } from "@/lib/ease";
import type { SceneClock } from "@/lib/replayClock";
import { CHECK_GAP, CHECK_POP, CHECK_START, COIN_COUNT, PAID_COINS, type Story } from "@/lib/story";
import { Track } from "@/lib/tracks";
import { exitProgress, type Frame, type HuntPlan } from "@/lib/timeline";

// Coin phase: -1 is up in the air and out of sight, 0 is in the stack, 1 has flown into the grid.
const COIN_DROP_MS = 600;
const COIN_DROP_GAP_MS = 60;
const COIN_FLIGHT_MS = 700;
const COIN_FLIGHT_GAP_MS = 80;
const CUBE_DELAY_MS = 800;
const CUBE_SINK_MS = 900;
const SHIMMER_AFTER_MS = CUBE_DELAY_MS + CUBE_SINK_MS + 50;
const LABEL_DELAY_MS = 1300;
const DIM_MS = 400;
export const DIMMED = 0.4;
const FROST_AFTER_MS = 300;
const FROST_MS = 600;
// The clock runs backwards at this many times normal speed when the visitor scrolls up.
const REWIND_SPEED = 2.5;
// A gap longer than this many milliseconds means steps were skipped, so the clock speeds up to catch up.
const CATCH_UP_MS = 4000;

function coinTarget(step: number, index: number): number {
  if (step === 0) return -1;
  if (step === 1) return 0;
  return index >= COIN_COUNT - PAID_COINS ? 1 : 0;
}

// The scroll story's director. It is the scene's clock: it holds the replay time that the island draws from, and it
// holds the small animations that belong only to the story, the coins, the buried cube and the dimming. Every one of
// them is a function of the step number, so scrolling back simply glides to the earlier state.
export class StoryDirector implements SceneClock {
  step = 0;
  t: number;
  now = 0;
  readonly coins = Array.from({ length: COIN_COUNT }, () => new Track(-1));
  readonly cube = new Track(0);
  readonly dim = new Track(1);
  readonly stackLabel = new Track(0);
  shimmerAt = Infinity;
  // Set by the scene. With reduced motion the scene only draws when asked, so a step change asks for one frame.
  wake: (() => void) | null = null;

  constructor(
    readonly story: Story,
    private readonly reduced: boolean,
  ) {
    this.t = story.times.rest;
    if (reduced) this.settle();
  }

  get plan(): HuntPlan {
    return this.story.plan;
  }

  setStep(next: number) {
    const prev = this.step;
    if (next === prev) return;
    this.step = next;
    if (this.reduced) this.settle();
    else this.retarget(prev, next);
    this.wake?.();
  }

  advance(deltaMs: number) {
    // A long gap, such as a tab coming back, must not skip whole animations.
    const dt = Math.min(deltaMs, 100);
    this.now += dt;
    if (this.reduced) return;
    const target = this.targetTime();
    const gap = target - this.t;
    if (gap > 0) this.t = Math.min(target, this.t + dt * Math.max(1, gap / CATCH_UP_MS));
    else if (gap < 0) this.t = Math.max(target, this.t - dt * REWIND_SPEED);
  }

  frame(): Frame {
    return { plan: this.plan, huntIndex: 0, t: this.t, exit: exitProgress(this.plan, this.t), reduced: this.reduced };
  }

  // 0 before the chest has sunk, 1 once the treasure tile is frost-white.
  frost(): number {
    return easeInOutCubic((this.t - this.plan.exitStart - FROST_AFTER_MS) / FROST_MS);
  }

  // How far dug tile number index has got with its checkmark, 0 to 1 with a little overshoot.
  check(index: number): number {
    return easeOutBack((this.t - this.plan.exitStart - CHECK_START - index * CHECK_GAP) / CHECK_POP);
  }

  private targetTime(): number {
    const { rest, afterTwoDigs, afterHit, afterExit } = this.story.times;
    if (this.step <= 2) return rest;
    if (this.step <= 4) return afterTwoDigs;
    if (this.step === 5) return afterHit;
    return afterExit;
  }

  // Reduced motion: every step shows its end state at once.
  private settle() {
    this.t = this.targetTime();
    this.coins.forEach((track, i) => track.snap(coinTarget(this.step, i)));
    this.cube.snap(this.step >= 2 ? 1 : 0);
    this.dim.snap(this.step === 4 ? DIMMED : 1);
    this.stackLabel.snap(this.step === 1 ? 1 : 0);
    this.shimmerAt = Infinity;
  }

  private retarget(prev: number, next: number) {
    const now = this.now;
    this.coins.forEach((track, i) => {
      const to = coinTarget(next, i);
      const from = track.target;
      if (to === from) return;
      const fromTop = COIN_COUNT - 1 - i;
      if (from === -1 && to === 0) track.glide(0, now, COIN_DROP_MS, i * COIN_DROP_GAP_MS, easeOutBounce);
      else if (from === 0 && to === -1) track.glide(-1, now, 300, fromTop * 25, easeInCubic);
      else if (from === 0 && to === 1) track.glide(1, now, COIN_FLIGHT_MS, fromTop * COIN_FLIGHT_GAP_MS, easeInOutCubic);
      else if (from === 1 && to === 0) track.glide(0, now, COIN_FLIGHT_MS, fromTop * COIN_FLIGHT_GAP_MS, easeInOutCubic);
      else track.glide(to, now, 900, i * 40, easeInOutCubic);
    });

    if (next >= 2) this.cube.glide(1, now, CUBE_SINK_MS, CUBE_DELAY_MS, easeInOutCubic);
    else this.cube.glide(0, now, 500, 0, easeInOutCubic);
    if (prev < 2 && next >= 2) this.shimmerAt = now + SHIMMER_AFTER_MS;
    if (next < 2) this.shimmerAt = Infinity;

    if (next === 1) this.stackLabel.glide(1, now, 300, LABEL_DELAY_MS, easeOutCubic);
    else this.stackLabel.glide(0, now, 200, 0, easeOutCubic);

    this.dim.glide(next === 4 ? DIMMED : 1, now, DIM_MS, 0, easeInOutCubic);
  }
}
