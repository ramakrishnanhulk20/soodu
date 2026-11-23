import { clamp01, easeOutBack, easeOutExpo, lerp } from "./ease";
import { candidatesAfter, clue as clueFor, dist, SQUARES } from "./heat";
import type { HeroHunt } from "./replays";

export const DIG_INTERVAL = 1800;
export const AFTER_HIT_INTERVAL = 900;
export const BAND_DELAY = 350;
export const COUNTER_MS = 500;
export const COUNTER_SPRING_MS = 420;
export const HOLD_MS = 3000;
export const EXIT_MS = 800;
export const FIRST_START_MS = 1400;
// A short rest between the end of one hunt and the first shovel of the next.
export const NEXT_LEAD_MS = 400;
export const RIPPLE_MS_PER_UNIT = 30;
export const BAND_FADE_MS = 450;

export interface Band {
  dig: number;
  square: number;
  clue: number;
  stepStart: number;
  settleAt: number;
  cells: { cell: number; d: number }[];
}

export interface CounterStep {
  start: number;
  from: number;
  to: number;
}

export interface HuntPlan {
  hunt: HeroHunt;
  digCount: number;
  hitIndex: number | null;
  landTimes: number[];
  counts: number[];
  elimStep: Int16Array;
  bands: Band[];
  counterSteps: CounterStep[];
  endTime: number;
  hitStart: number;
  exitStart: number;
  duration: number;
}

export interface Frame {
  plan: HuntPlan;
  huntIndex: number;
  t: number;
  exit: number;
  reduced: boolean;
}

export interface Discrete {
  huntIndex: number;
  landed: number;
  applied: number;
  ended: boolean;
  captionHunt: number;
  captionApplied: number;
  captionEnded: boolean;
  leaving: boolean;
}

export function landingOf(plan: HuntPlan, dig: number): number {
  return plan.landTimes[dig];
}

export function stepOf(plan: HuntPlan, dig: number): number {
  return plan.landTimes[dig] + BAND_DELAY;
}

export function buildPlan(hunt: HeroHunt): HuntPlan {
  const digCount = hunt.digs.length;
  const hitIndex = hunt.digs.findIndex((dig) => dig.clue === 5);
  const hit = hitIndex === -1 ? null : hitIndex;

  // Digs up to and including the first hit land 1.8s apart. Every dig after the hit follows 0.9s later.
  const landTimes: number[] = [];
  let clock = 0;
  for (let k = 0; k < digCount; k++) {
    landTimes.push(clock);
    clock += hit !== null && k >= hit ? AFTER_HIT_INTERVAL : DIG_INTERVAL;
  }

  // The last dig gets its full slot, except a dig that comes after the hit, which only gets the short one.
  const last = digCount - 1;
  const endTime =
    digCount === 0 ? 0 : landTimes[last] + (hit !== null && last > hit ? AFTER_HIT_INTERVAL : DIG_INTERVAL);
  return planFromSchedule(hunt, landTimes, endTime, endTime + HOLD_MS);
}

// Everything that follows from a hunt and a landing schedule: the narrowing counts, the heat bands and the counter.
// The hero's own schedule goes through buildPlan. The scroll story brings its own landing times and exit time.
export function planFromSchedule(hunt: HeroHunt, landTimes: number[], endTime: number, exitStart: number): HuntPlan {
  const digCount = hunt.digs.length;
  const hitIndex = hunt.digs.findIndex((dig) => dig.clue === 5);
  const hit = hitIndex === -1 ? null : hitIndex;

  const counts: number[] = [SQUARES];
  const possible: Uint8Array[] = [new Uint8Array(SQUARES).fill(1)];
  for (let k = 0; k < digCount; k++) {
    const left = candidatesAfter(hunt.digs.slice(0, k + 1));
    const flags = new Uint8Array(SQUARES);
    for (const square of left) flags[square] = 1;
    possible.push(flags);
    counts.push(left.length);
  }

  const elimStep = new Int16Array(SQUARES).fill(-1);
  for (let cell = 0; cell < SQUARES; cell++) {
    for (let k = 0; k < digCount; k++) {
      if (possible[k + 1][cell] === 0) {
        elimStep[cell] = k;
        break;
      }
    }
  }

  const stepAt = (k: number) => landTimes[k] + BAND_DELAY;

  const bands: Band[] = [];
  hunt.digs.forEach((dig, k) => {
    if (dig.clue === 5 && k !== hit) return;
    const cells: { cell: number; d: number }[] = [];
    for (let cell = 0; cell < SQUARES; cell++) {
      const d = dist(cell, dig.square);
      if (clueFor(d) === dig.clue) cells.push({ cell, d });
    }
    const reach = cells.reduce((far, { d }) => Math.max(far, d), 0);
    bands.push({
      dig: k,
      square: dig.square,
      clue: dig.clue,
      stepStart: stepAt(k),
      settleAt: stepAt(k) + reach * RIPPLE_MS_PER_UNIT + BAND_FADE_MS,
      cells,
    });
  });

  const counterSteps: CounterStep[] = [];
  for (let k = 0; k < digCount; k++) {
    counterSteps.push({ start: stepAt(k), from: counts[k], to: counts[k + 1] });
  }
  const finalCount = hit === null ? 1 : counts[digCount];
  if (hit === null) counterSteps.push({ start: endTime, from: counts[digCount], to: 1 });
  counterSteps.push({ start: exitStart, from: finalCount, to: SQUARES });

  return {
    hunt,
    digCount,
    hitIndex: hit,
    landTimes,
    counts,
    elimStep,
    bands,
    counterSteps,
    endTime,
    hitStart: hit === null ? endTime : stepAt(hit),
    exitStart,
    duration: exitStart + EXIT_MS,
  };
}

// The frame a visitor with reduced motion sees: every band at its final strength, the chest open and still.
export function restingTime(plan: HuntPlan): number {
  return Math.max(plan.endTime, plan.hitStart) + 1700;
}

export function discreteAt(plan: HuntPlan, t: number): { landed: number; applied: number; ended: boolean } {
  let landed = 0;
  let applied = 0;
  for (let k = 0; k < plan.digCount; k++) {
    if (t >= landingOf(plan, k)) landed++;
    if (t >= stepOf(plan, k)) applied++;
  }
  return { landed, applied, ended: t >= plan.endTime };
}

export function exitProgress(plan: HuntPlan, t: number): number {
  return clamp01((t - plan.exitStart) / EXIT_MS);
}

export function counterAt(plan: HuntPlan, t: number): number {
  let value: number = SQUARES;
  for (const step of plan.counterSteps) {
    if (t >= step.start) {
      value = lerp(step.from, step.to, easeOutExpo((t - step.start) / COUNTER_MS));
    }
  }
  return value;
}

// The counter number springs from 1.18 back to 1 each time its value changes.
export function counterScaleAt(plan: HuntPlan, t: number): number {
  let start = -Infinity;
  for (const step of plan.counterSteps) {
    if (step.from !== step.to && t >= step.start) start = step.start;
  }
  if (start === -Infinity) return 1;
  const progress = (t - start) / COUNTER_SPRING_MS;
  if (progress >= 1) return 1;
  return lerp(1.18, 1, easeOutBack(progress));
}

const CLUE_WORDS = [
  "11 or more squares from the treasure.",
  "7 to 10 squares from the treasure.",
  "4 to 6 squares from the treasure.",
  "2 to 3 squares from the treasure.",
  "1 square from the treasure.",
];

export function clueCardFor(plan: HuntPlan, applied: number, ended: boolean): { top: string; text: string } {
  const hunt = plan.hunt;
  const top = `HUNT #${hunt.id} · DIG ${applied} OF ${plan.digCount}`;
  if (ended && plan.hitIndex === null) {
    return { top, text: `${plan.digCount} digs, no hit. The reveal shows it was here.` };
  }
  if (applied === 0) return { top, text: "256 squares. One holds the treasure." };
  const k = applied - 1;
  const level = hunt.digs[k].clue;
  if (level === 5) {
    if (k === plan.hitIndex) {
      return { top, text: `Hit! Treasure found, ${hunt.winnings / 1e6} cUSDT paid.` };
    }
    return { top, text: "Re-dug the treasure. The chain can't tell this dig from any other." };
  }
  return { top, text: CLUE_WORDS[level] };
}

export function describeHunt(hunt: HeroHunt): string {
  const found =
    hunt.firstHitIndex === null
      ? `the treasure was not found in ${hunt.digs.length} digs`
      : `the treasure was found on dig ${hunt.firstHitIndex + 1}`;
  return `Replay of hunt ${hunt.id} on Sepolia: ${found}`;
}
