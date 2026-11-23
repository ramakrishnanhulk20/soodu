import { exitProgress, FIRST_START_MS, NEXT_LEAD_MS, restingTime, type Frame, type HuntPlan } from "./timeline";

// What the scene needs from a clock: move it forward once per rendered frame, then read the frame it publishes.
export interface SceneClock {
  advance(deltaMs: number): void;
  frame(): Frame;
}

// One clock for the whole hero. The scene advances it once per rendered frame and everything that draws,
// the island and the cards, reads the frame it publishes.
export class ReplayClock implements SceneClock {
  huntIndex = 0;
  t: number;

  constructor(
    private readonly plans: HuntPlan[],
    private readonly reduced: boolean,
  ) {
    this.t = reduced ? restingTime(plans[0]) : -FIRST_START_MS;
  }

  advance(deltaMs: number) {
    if (this.reduced) return;
    // A long gap, such as a tab coming back, must not skip whole digs.
    this.t += Math.min(deltaMs, 100);
    while (this.t >= this.plans[this.huntIndex].duration) {
      this.t -= this.plans[this.huntIndex].duration + NEXT_LEAD_MS;
      this.huntIndex = (this.huntIndex + 1) % this.plans.length;
    }
  }

  frame(): Frame {
    const plan = this.plans[this.huntIndex];
    return { plan, huntIndex: this.huntIndex, t: this.t, exit: exitProgress(plan, this.t), reduced: this.reduced };
  }
}
