import type { IslandBookView, IslandDigView, IslandView } from "./islandMachine.ts";
import { type DigView, type GameView, HIT_CLUE } from "./machine.ts";

/*
 * The island's screen stands on the same board, shovel rack and chips as the solo screen, and those draw from a
 * GameView. These two functions say what the island's view means in that shape, and nothing else: no number here
 * is made up, every dig is one of the player's own digs as the island's engine holds it.
 */

function inFlight(dig: DigView): boolean {
  return dig.square !== null && dig.clue === null && dig.status !== "sealed" && dig.status !== "done";
}

/**
 * A dig that has landed stays "opening" until its clue is read, and the engine reads clues only with the player's
 * permit. Without one the clue is not on its way, so the board shows the dig as sealed instead of as a dig in flight.
 */
function asDig(dig: IslandDigView, index: number, hasPermit: boolean): DigView {
  const sealed = !hasPermit && dig.clue === null && dig.status === "opening";
  return { index, square: dig.square, clue: dig.clue, status: sealed ? "sealed" : dig.status, squareHandle: dig.squareHandle, clueHandle: dig.clueHandle, txHash: dig.txHash };
}

function shell(view: IslandView, isGuest: boolean): Omit<GameView, "phase" | "hunt"> {
  return { status: view.status, error: view.error, player: view.player, isGuest, hasPermit: view.hasPermit, balance: view.balance, result: null, pendingClaims: [], timings: [] };
}

function hitIn(digs: readonly DigView[]): number | null {
  const hit = digs.findIndex((dig) => dig.clue === HIT_CLUE);
  return hit === -1 ? null : hit;
}

/**
 * The player's side of the open round as the board draws it: every dig of every counted book of theirs, in the
 * order the books were bought, numbered from 0. All of them narrow the same treasure, so the board and the
 * counter read them as one search. A book that was not counted reads 7 on every dig, which says nothing about
 * the treasure, so its digs are left off. No book in the round means no board.
 */
export function boardOf(view: IslandView, isGuest: boolean): GameView {
  const round = view.round;
  if (round === null || view.books.length === 0) return { ...shell(view, isGuest), phase: "ready", hunt: null };
  const digs = view.books.filter((book) => book.counted !== false).flatMap((book) => book.digs);
  const numbered = digs.map((dig, index) => asDig(dig, index, view.hasPermit));
  return {
    ...shell(view, isGuest),
    phase: numbered.some(inFlight) ? "busy" : "digging",
    hunt: { id: round.id, paid: true, digs: numbered, deadlineBlock: 0n, blocksLeft: 0, canStop: false, hitIndex: hitIn(numbered), shovel: numbered.length },
  };
}

/** The book the shovel rack shows: the one with a dig in flight, else the one the next dig uses, else the newest. */
export function rackBook(view: IslandView): IslandBookView | null {
  if (view.books.length === 0) return null;
  const flying = view.books.find((book) => book.digs.some((dig) => inFlight(asDig(dig, dig.index, view.hasPermit))));
  if (flying !== undefined) return flying;
  return view.books.find((book) => book.bookId === view.activeBook) ?? view.books[view.books.length - 1]!;
}

/**
 * One book as the shovel rack draws it: its own six shovels, numbered as the chain numbers them. The rack marks
 * the next shovel only while the player can dig with this book.
 */
export function rackOf(view: IslandView, isGuest: boolean): GameView | null {
  const book = rackBook(view);
  if (book === null) return null;
  const digs = book.digs.map((dig) => asDig(dig, dig.index, view.hasPermit));
  const flying = digs.some(inFlight);
  const next = view.canDig && view.activeBook === book.bookId;
  return {
    ...shell(view, isGuest),
    phase: flying ? "busy" : next ? "digging" : "finishing",
    hunt: { id: BigInt(book.bookId), paid: book.counted, digs, deadlineBlock: 0n, blocksLeft: 0, canStop: false, hitIndex: hitIn(digs), shovel: digs.length },
  };
}
