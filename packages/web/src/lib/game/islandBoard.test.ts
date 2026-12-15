// What the island's view means to the shared board and the shovel rack. Not covered here: the drawing itself,
// which the screen's lab page shows against the live island.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "viem";
import { boardOf, rackBook, rackOf } from "./islandBoard.ts";
import type { IslandBookView, IslandDigView, IslandView } from "./islandMachine.ts";

const ME: Address = "0x00000000000000000000000000000000000000aa";

function dig(index: number, square: number | null, clue: number | null, status: IslandDigView["status"] = clue === null ? "opening" : "done"): IslandDigView {
  return { index, square, clue, marker: clue === null ? null : 0, status, squareHandle: null, clueHandle: null, txHash: null };
}

function book(bookId: number, digs: IslandDigView[], counted: boolean | null = true): IslandBookView {
  return { bookId, counted, digs, shovelsLeft: 6 - digs.length };
}

function view(over: Partial<IslandView> = {}): IslandView {
  return {
    phase: "digging",
    status: null,
    error: null,
    player: ME,
    hasPermit: true,
    balance: null,
    paused: false,
    round: { id: 4n, books: 1, openBlock: 100n, pot: null, sponsored: 0n, found: null },
    field: [],
    books: [],
    activeBook: null,
    canBuy: false,
    canDig: false,
    canSettle: false,
    canOpenRound: false,
    result: null,
    last: null,
    claims: [],
    ...over,
  };
}

test("no book in the round means no board and no rack", () => {
  assert.equal(boardOf(view(), true).hunt, null);
  assert.equal(rackOf(view(), true), null);
  assert.equal(boardOf(view({ round: null, books: [book(8, [])] }), true).hunt, null);
});

test("the board carries every dig of every counted book, numbered from 0 in the order the books were bought", () => {
  const first = book(8, [dig(0, 10, 1), dig(1, 20, 2), dig(2, 30, 0), dig(3, 40, 0), dig(4, 50, 3), dig(5, 60, 1)]);
  const second = book(11, [dig(0, 70, 4)]);
  const board = boardOf(view({ books: [first, second], activeBook: 11 }), false);
  assert.equal(board.hunt?.id, 4n);
  assert.deepEqual(board.hunt?.digs.map((d) => [d.index, d.square, d.clue]), [[0, 10, 1], [1, 20, 2], [2, 30, 0], [3, 40, 0], [4, 50, 3], [5, 60, 1], [6, 70, 4]]);
  assert.equal(board.hunt?.hitIndex, null);
  assert.equal(board.phase, "digging");
  assert.equal(board.isGuest, false);
});

test("a book that was not counted is left off the board, and still has its rack", () => {
  const uncounted = book(9, [dig(0, 12, 7)], false);
  const board = boardOf(view({ books: [uncounted] }), true);
  assert.deepEqual(board.hunt?.digs, []);
  const rack = rackOf(view({ books: [uncounted] }), true);
  assert.equal(rack?.hunt?.paid, false);
  assert.equal(rack?.hunt?.digs[0]?.clue, 7);
});

test("a dig in flight makes the board busy and picks the rack's book", () => {
  const done = book(8, [dig(0, 10, 1)]);
  const flying = book(11, [dig(0, 70, 0), dig(1, 71, null, "sending")]);
  const now = view({ phase: "busy", books: [done, flying], activeBook: 8 });
  assert.equal(boardOf(now, true).phase, "busy");
  assert.equal(rackBook(now)?.bookId, 11);
  assert.equal(rackOf(now, true)?.phase, "busy");
});

test("the hit is the dig that read Found, wherever its book sits", () => {
  const first = book(8, [dig(0, 10, 1), dig(1, 20, 2)]);
  const second = book(11, [dig(0, 70, 4), dig(1, 86, 5)]);
  const board = boardOf(view({ phase: "closing", books: [first, second] }), true);
  assert.equal(board.hunt?.hitIndex, 3);
  assert.equal(board.hunt?.digs[3]?.square, 86);
  assert.equal(rackOf(view({ phase: "closing", books: [first, second] }), true)?.hunt?.hitIndex, 1);
});

test("the rack marks the next shovel only while the player can dig with that book", () => {
  const mine = book(8, [dig(0, 10, 1)]);
  assert.equal(rackOf(view({ books: [mine], activeBook: 8, canDig: true }), true)?.phase, "digging");
  assert.equal(rackOf(view({ books: [mine], activeBook: 8, canDig: false }), true)?.phase, "finishing");
});

test("the rack shows the book the next dig uses, and the newest book when none can dig", () => {
  const used = book(8, [dig(0, 1, 0), dig(1, 2, 0), dig(2, 3, 0), dig(3, 4, 0), dig(4, 5, 0), dig(5, 6, 0)]);
  const fresh = book(11, []);
  const newest = book(14, []);
  assert.equal(rackBook(view({ books: [used, fresh, newest], activeBook: 11 }))?.bookId, 11);
  assert.equal(rackBook(view({ books: [used, fresh, newest], activeBook: null }))?.bookId, 14);
});

test("without the permit a landed dig is shown sealed, not as a dig in flight", () => {
  const mine = book(8, [dig(0, 10, null, "opening")]);
  const sealed = view({ hasPermit: false, books: [mine], activeBook: 8 });
  assert.equal(boardOf(sealed, true).phase, "digging");
  assert.equal(boardOf(sealed, true).hunt?.digs[0]?.status, "sealed");
  assert.equal(rackOf(sealed, true)?.hunt?.digs[0]?.status, "sealed");
  const opening = view({ hasPermit: true, books: [mine], activeBook: 8 });
  assert.equal(boardOf(opening, true).phase, "busy");
  assert.equal(boardOf(opening, true).hunt?.digs[0]?.status, "opening");
});
