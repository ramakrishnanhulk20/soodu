import type { GameView } from "./machine.ts";

/*
 * How long the site made a player wait before the first dig was possible, measured from the screen's own view
 * changes. It counts the two stretches where the player can do nothing but wait: making the guest wallet, and
 * starting the hunt. The time a player spends reading between the two is theirs and is left out.
 */

/** The part of a view the clock reads. A recorded view and a live one both have it. */
export type ClockView = Pick<GameView, "phase" | "isGuest"> & { hunt: unknown };

export type StartClock = {
  /** When Play as guest was tapped, until the wallet is ready. */
  tappedAt: number | null;
  /** What the guest wallet took, kept for the first start after it. */
  walletMs: number | null;
  /** When Start a hunt was pressed, while that start is running. */
  startedAt: number | null;
};

export type StartMeasure = {
  seconds: number;
  /** True when the figure runs from the tap on Play as guest: a brand-new player's whole wait. */
  fromFirstTap: boolean;
};

export const emptyStartClock: StartClock = { tappedAt: null, walletMs: null, startedAt: null };

/**
 * Takes one change of view at time `now`, in milliseconds on any clock that only moves forward. Returns the clock
 * after it, and a measure on the one change where a hunt has just started.
 */
export function tickStartClock(clock: StartClock, before: ClockView | null, view: ClockView, now: number): { clock: StartClock; measure: StartMeasure | null } {
  if (before === null) return { clock, measure: null };
  if (view.phase === "signed-out") return { clock: emptyStartClock, measure: null };

  if (before.phase === "signed-out" && view.phase === "signing-in") {
    return { clock: { ...emptyStartClock, tappedAt: now }, measure: null };
  }

  if (clock.tappedAt !== null && (view.phase === "ready" || view.phase === "paused")) {
    // A sign-in with Google or email passes through the same phase, and its seconds are the player's own typing.
    return { clock: { ...clock, tappedAt: null, walletMs: view.isGuest ? now - clock.tappedAt : null }, measure: null };
  }

  if (before.phase !== "starting" && view.phase === "starting") {
    return { clock: { ...clock, startedAt: now }, measure: null };
  }

  if (before.phase === "starting" && view.phase !== "starting") {
    if (clock.startedAt === null || before.hunt !== null || view.hunt === null) {
      // A start that failed took time the figure would not show, so the next one is measured on its own.
      return { clock: { ...clock, walletMs: null, startedAt: null }, measure: null };
    }
    const ms = now - clock.startedAt + (clock.walletMs ?? 0);
    return { clock: emptyStartClock, measure: { seconds: Math.round(ms / 1000), fromFirstTap: clock.walletMs !== null } };
  }

  return { clock, measure: null };
}

/** The line the play screen shows under "A treasure is buried", from the player's own measured wait. */
export function startLine(measure: StartMeasure): string {
  const unit = measure.seconds === 1 ? "second" : "seconds";
  if (measure.fromFirstTap) {
    return `A wallet and a sealed treasure in ${measure.seconds} ${unit}, measured in your browser. No wallet app, no faucet, no fee.`;
  }
  return `This hunt took ${measure.seconds} ${unit} to start, measured in your browser.`;
}
