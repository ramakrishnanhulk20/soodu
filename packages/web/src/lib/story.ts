import type { HeroHunt } from "./replays";
import { BAND_DELAY, planFromSchedule, type HuntPlan } from "./timeline";

export const STORY_STEPS = 6;

// The story drops 12 coins, and 5 of them fly into the grid when the player pays.
export const COIN_COUNT = 12;
export const PAID_COINS = 5;

const FIRST_DIG_GAP = 1200;
const LATER_DIG_GAP = 600;
const PAUSE_BEFORE_LATER_DIGS = 500;
const SHOVEL_LEAD = 600;
const CHEST_REST = 1700;
const EXIT_DELAY = 200;

// After the chest sinks, one checkmark pops over each dug tile, 200ms apart.
export const CHECK_START = 600;
export const CHECK_GAP = 200;
export const CHECK_POP = 400;

// The story's own clock, in milliseconds. Each value is where the clock rests while a step is on screen.
export interface StoryTimes {
  rest: number;
  afterTwoDigs: number;
  afterHit: number;
  afterExit: number;
}

export interface Story {
  hunt: HeroHunt;
  plan: HuntPlan;
  times: StoryTimes;
}

// The first paid hunt, in the hero's replay order, that found the treasure by dig 5 and whose first two digs were on
// different squares. The first two digs must also be misses, because steps 3 and 4 show them before the hit.
export function pickStoryHunt(hunts: HeroHunt[]): HeroHunt | null {
  return (
    hunts.find(
      (hunt) =>
        hunt.firstHitIndex !== null &&
        hunt.firstHitIndex >= 2 &&
        hunt.firstHitIndex <= 4 &&
        hunt.digs[0].square !== hunt.digs[1].square,
    ) ?? null
  );
}

// The story shows the digs up to and including the first hit. Digs after the hit are not part of it.
export function buildStory(source: HeroHunt): Story {
  const hit = source.firstHitIndex as number;
  const hunt: HeroHunt = { ...source, digs: source.digs.slice(0, hit + 1) };
  const count = hunt.digs.length;

  // A first pass with even spacing tells us when the first two clue bands have finished spreading.
  const trial = planFromSchedule(
    hunt,
    hunt.digs.map((_, k) => k * FIRST_DIG_GAP),
    0,
    0,
  );
  const afterTwoDigs = Math.max(...trial.bands.filter((band) => band.dig <= 1).map((band) => band.settleAt));

  const laterStart = afterTwoDigs + PAUSE_BEFORE_LATER_DIGS;
  const landTimes = hunt.digs.map((_, k) => (k < 2 ? k * FIRST_DIG_GAP : laterStart + (k - 2) * LATER_DIG_GAP));
  const afterHit = landTimes[hit] + BAND_DELAY + CHEST_REST;
  const exitStart = afterHit + EXIT_DELAY;
  const plan = planFromSchedule(hunt, landTimes, landTimes[count - 1] + LATER_DIG_GAP, exitStart);

  return {
    hunt,
    plan,
    times: {
      rest: -SHOVEL_LEAD,
      afterTwoDigs,
      afterHit,
      afterExit: exitStart + CHECK_START + (count - 1) * CHECK_GAP + CHECK_POP,
    },
  };
}
