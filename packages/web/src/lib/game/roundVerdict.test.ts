import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, Hex } from "viem";
import type { BookCheck, RoundCheck } from "./islandCheck.ts";
import { roundVerdict, sealedBooks } from "./roundVerdict.ts";

const WINNER: Address = "0x00000000000000000000000000000000000000aa";
const OTHER: Address = "0x00000000000000000000000000000000000000bb";
const handle = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;

function book(bookId: number, player: Address, over: Partial<BookCheck> = {}): BookCheck {
  return { bookId, player, digs: 2, published: false, counted: null, dug: [], fair: null, ...over };
}

function published(bookId: number, player: Address, fair: boolean): BookCheck {
  return book(bookId, player, { published: true, counted: { value: true, verified: true }, fair });
}

function round(stage: 1 | 2 | 3 | 4, over: Partial<RoundCheck> = {}): RoundCheck {
  const finished = stage >= 2;
  return {
    chain: {
      roundId: 4n,
      stage,
      winner: finished ? WINNER : null,
      winningBook: finished ? 8 : 0,
      books: 2,
      openBlock: 100n,
      settleBlock: finished ? 200n : null,
      payoutPending: false,
      clearTreasure: stage === 4 ? 71 : null,
      handles: { treasure: handle(1), marker: handle(2), pot: handle(3) },
      readAt: 300n,
      revealAt: finished ? 296n : null,
    },
    log: null,
    treasure: stage >= 3 ? { value: 71, verified: true } : null,
    pot: finished ? { value: 9_000_000n, verified: true } : null,
    digs: [],
    winningDig: finished ? 0 : null,
    winnerFair: finished ? true : null,
    books: finished ? [book(7, OTHER), book(8, WINNER)] : [],
    fair: stage >= 3 ? true : null,
    ...over,
  };
}

test("an open round has no verdict", () => {
  assert.deepEqual(roundVerdict(round(1)), { kind: "open" });
});

test("a won round with its treasure sealed says only whether the winner and the pot held", () => {
  assert.deepEqual(roundVerdict(round(2)), { kind: "won", sound: true });
  assert.deepEqual(roundVerdict(round(2, { winnerFair: false })), { kind: "won", sound: false });
  assert.deepEqual(roundVerdict(round(2, { pot: { value: 9_000_000n, verified: false } })), { kind: "won", sound: false });
});

test("fair is said only when the winning book is published and fair", () => {
  const both = [published(7, OTHER, true), published(8, WINNER, true)];
  assert.deepEqual(roundVerdict(round(4, { books: both })), { kind: "fair" });
  assert.deepEqual(roundVerdict(round(3, { books: [book(7, OTHER), published(8, WINNER, true)] })), { kind: "fair" });
});

test("a round whose winning book is sealed names no verdict, however much else checks out", () => {
  assert.deepEqual(roundVerdict(round(4)), { kind: "winner-sealed" });
  assert.deepEqual(roundVerdict(round(4, { books: [published(7, OTHER, true), book(8, WINNER)] })), { kind: "winner-sealed" });
});

test("one unfair public value makes the round not fair, whoever published", () => {
  assert.deepEqual(roundVerdict(round(4, { fair: false, books: [published(7, OTHER, false), published(8, WINNER, true)] })), { kind: "not-fair" });
  assert.deepEqual(roundVerdict(round(4, { fair: false, winnerFair: false })), { kind: "not-fair" });
  assert.deepEqual(roundVerdict(round(3, { fair: false, treasure: { value: 71, verified: false } })), { kind: "not-fair" });
});

test("the books a verdict does not cover are named by number", () => {
  assert.deepEqual(sealedBooks(round(4)), [7, 8]);
  assert.deepEqual(sealedBooks(round(4, { books: [published(7, OTHER, true), book(8, WINNER)] })), [8]);
  assert.deepEqual(sealedBooks(round(4, { books: [published(7, OTHER, true), published(8, WINNER, true)] })), []);
});
