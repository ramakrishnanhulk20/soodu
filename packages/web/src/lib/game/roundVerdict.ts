import type { RoundCheck } from "./islandCheck.ts";

/*
 * What a round's page may say about a finished check (ARCHITECTURE j9). The word "fair" is kept for a round whose
 * winning dig anyone can see: checkRound's own `fair` also holds when the winning book is still sealed, because it
 * covers only what is public, so the page then names the treasure instead of giving a verdict.
 */

export type RoundVerdict =
  /** Still being played: nothing is checked. */
  | { kind: "open" }
  /** Won, treasure sealed: the winner and the pot are checked, and `sound` says whether they held. */
  | { kind: "won"; sound: boolean }
  /** Every public value checks out and the winning book is public too. */
  | { kind: "fair" }
  /** Every public value checks out, but the winning book is not published, so its dig is not public. */
  | { kind: "winner-sealed" }
  | { kind: "not-fair" };

/** The books of the round whose players have not published them, by number. */
export function sealedBooks(check: RoundCheck): number[] {
  return check.books.filter((book) => !book.published).map((book) => book.bookId);
}

export function roundVerdict(check: RoundCheck): RoundVerdict {
  const chain = check.chain;
  if (chain.stage === 1) return { kind: "open" };
  if (check.treasure === null) return { kind: "won", sound: check.winnerFair === true && check.pot?.verified === true };
  if (check.fair !== true) return { kind: "not-fair" };
  const winner = check.books.find((book) => book.bookId === chain.winningBook);
  // A published winning book that checkRound found fair has its winning dig on the treasure, by the marker rule.
  return winner !== undefined && winner.published && winner.fair === true ? { kind: "fair" } : { kind: "winner-sealed" };
}
