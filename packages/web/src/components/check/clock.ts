import type { SceneClock } from "@/lib/replayClock";
import { buildPlan, exitProgress, NEXT_LEAD_MS, restingTime, type Frame, type HuntPlan } from "@/lib/timeline";

// A plan with no digs, held far before its start: the island shows bare sand and a sunk chest.
const REST_PLAN: HuntPlan = buildPlan({ id: 0, finishBlock: 0, treasure: 0, winnings: 0, firstHitIndex: null, confirmReveal: "", digs: [] });
const REST_T = -1_000_000;
// A long gap, such as a tab coming back, must not skip whole digs.
const MAX_STEP_MS = 100;

export type ClockStatus = "rest" | "playing" | "ended";

/**
 * One plan played once and held at its resting frame. It counts wall time itself instead of trusting the scene's
 * delta, because the scene stops drawing when the island scrolls off a phone screen, and the ledger beside it
 * must keep ticking. Whoever calls advance, the scene or the timer, gets the same answer.
 */
export class CheckClock implements SceneClock {
  plan: HuntPlan = REST_PLAN;
  t = REST_T;
  status: ClockStatus = "rest";
  private last = 0;

  constructor(private readonly reduced: boolean) {}

  rest() {
    this.plan = REST_PLAN;
    this.t = REST_T;
    this.status = "rest";
  }

  play(plan: HuntPlan) {
    this.plan = plan;
    this.last = performance.now();
    if (this.reduced) {
      this.t = restingTime(plan);
      this.status = "ended";
    } else {
      this.t = -NEXT_LEAD_MS;
      this.status = "playing";
    }
  }

  /** Starts the same plan again at t = 0. */
  replay() {
    if (this.status !== "ended" || this.reduced) return;
    this.t = 0;
    this.last = performance.now();
    this.status = "playing";
  }

  advance(_deltaMs: number) {
    if (this.status !== "playing") return;
    const now = performance.now();
    this.t += Math.min(now - this.last, MAX_STEP_MS);
    this.last = now;
    const resting = restingTime(this.plan);
    if (this.t >= resting) {
      this.t = resting;
      this.status = "ended";
    }
  }

  frame(): Frame {
    return { plan: this.plan, huntIndex: 0, t: this.t, exit: exitProgress(this.plan, this.t), reduced: this.reduced };
  }
}
