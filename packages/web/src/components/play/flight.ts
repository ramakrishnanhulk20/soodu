import { type DigView, type GameView, SHOVELS, UNPAID_CLUE } from "@/lib/game/machine";
import { candidatesAfter, type DigReading } from "@/lib/heat";
import { STAGES } from "./copy";

/** A dig the player can see on the board: its square and its opened clue. */
export interface Reading extends DigReading {
  index: number;
}

/**
 * The digs that narrow the search: square and clue both known, a paid hunt, and a square counted once. A padding
 * dig re-digs a square already dug, so it adds nothing.
 */
export function readingsOf(digs: readonly DigView[]): Reading[] {
  const seen = new Set<number>();
  const out: Reading[] = [];
  for (const dig of digs) {
    if (dig.square === null || dig.clue === null || dig.clue === UNPAID_CLUE || seen.has(dig.square)) continue;
    seen.add(dig.square);
    out.push({ index: dig.index, square: dig.square, clue: dig.clue });
  }
  return out;
}

export function candidateCount(readings: readonly Reading[]): number {
  return candidatesAfter(readings).length;
}

/** A dig that repeats the square of an earlier dig is padding: the player cannot pick a dug square. */
export function isPadding(digs: readonly DigView[], dig: DigView): boolean {
  return dig.square !== null && digs.some((other) => other.index < dig.index && other.square === dig.square);
}

/** The square the engine will repeat next, as machine.ts padSquare decides it. */
export function padTarget(view: GameView): number | null {
  const hunt = view.hunt;
  if (hunt === null) return null;
  const last = hunt.digs.at(-1)?.square ?? null;
  if (hunt.hitIndex !== null) return hunt.digs[hunt.hitIndex]?.square ?? last;
  return last;
}

export interface Flight {
  square: number;
  /** 0 sealing, 1 sending, 2 settling, 3 opening, or -1 while the engine waits before a padding dig. */
  stage: number;
  padding: boolean;
  /** The digs on the board before this one, so the shovel number is known. */
  index: number;
}

/** The prize the player has at stake: the dig whose ladder row is gold, and whether the treasure is already found. */
export interface AtStake {
  index: number;
  found: boolean;
}

/**
 * Which dig the prize ladder and the rack point at. After a hit that is the hit dig. Before one it is the dig in flight,
 * or the next shovel while the player picks. A stopped, unpaid, finishing or finished hunt with no hit has none.
 */
export function atStake(view: GameView): AtStake | null {
  const hunt = view.hunt;
  if (hunt === null) return null;
  if (hunt.hitIndex !== null) return { index: hunt.hitIndex, found: true };
  if (hunt.paid === false || hunt.digs.some((dig) => dig.clue === UNPAID_CLUE)) return null;
  if (view.phase === "busy") {
    const flight = flightOf(view);
    return flight === null ? null : { index: flight.index, found: false };
  }
  if (view.phase === "digging" || view.phase === "needs-square") return hunt.digs.length < SHOVELS ? { index: hunt.digs.length, found: false } : null;
  return null;
}

/** The dig in flight, if any: a dig sealed, sent or settled but not yet read, or the pause before a padding dig. */
export function flightOf(view: GameView): Flight | null {
  const hunt = view.hunt;
  if (hunt === null) return null;
  const open = hunt.digs.find((dig) => dig.square !== null && dig.clue === null && dig.status !== "sealed" && dig.status !== "done");
  if (open !== undefined && open.square !== null) {
    const stage = STAGES.findIndex((entry) => entry.status === open.status);
    return { square: open.square, stage: stage === -1 ? 0 : stage, padding: isPadding(hunt.digs, open), index: open.index };
  }
  if (view.phase === "padding") {
    const square = padTarget(view);
    if (square !== null) return { square, stage: -1, padding: true, index: hunt.digs.length };
  }
  return null;
}

/** Shovel number n of 6 for the padding banner: the dig being sealed, or the one the engine is about to start. */
export function paddingShovel(view: GameView): number {
  const hunt = view.hunt;
  if (hunt === null) return 1;
  const open = hunt.digs.some((dig) => dig.clue === null && dig.status !== "sealed" && dig.status !== "done");
  return Math.min(SHOVELS, open ? hunt.digs.length : hunt.digs.length + 1);
}

