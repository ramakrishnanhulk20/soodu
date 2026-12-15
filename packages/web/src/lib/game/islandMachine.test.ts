// The island's rules for one player (ARCHITECTURE j4 to j7 and j13), driven event by event with a scripted chain
// in place of the network. Not covered here: islandActions.ts and the hook, which talk to Sepolia, Privy and
// Zama's relayer; rounds played from a real browser show those on the live chain.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address, Hex } from "viem";
import type { BookChain, IslandChain, RoundChain, RoundEntry, RoundLog } from "./island.ts";
import {
  type IslandAction,
  type IslandEvent,
  type IslandFacts,
  type IslandPress,
  type IslandState,
  type OwnBook,
  initialIslandState,
  nextAction,
  phaseOf,
  step,
  viewOf,
} from "./islandMachine.ts";

const ME: Address = "0x00000000000000000000000000000000000000aa";
const RIVAL: Address = "0x00000000000000000000000000000000000000bb";
const PROOF: Hex = "0x01abcdef";
const handle = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "e")}`;
const clueHandle = (bookId: number, index: number) => handle(0xc000 + bookId * 16 + index);
const markerHandle = (bookId: number, index: number) => handle(0xb000 + bookId * 16 + index);
const squareHandle = (bookId: number, index: number) => handle(0xa000 + bookId * 16 + index);
const POT = handle(0x9001);
const MARKER = handle(0x9002);

function roundChain(over: Partial<RoundChain> = {}): RoundChain {
  return {
    roundId: 3n,
    stage: 1,
    winner: null,
    winningBook: 0,
    books: 0,
    openBlock: 1_000n,
    settleBlock: null,
    payoutPending: false,
    clearTreasure: null,
    handles: { treasure: handle(0x9000), marker: MARKER, pot: POT },
    readAt: 2_000n,
    revealAt: null,
    ...over,
  };
}

function islandChain(over: Partial<IslandChain> = {}): IslandChain {
  return { readAt: 2_000n, paused: false, openRoundId: 3n, roundCount: 3n, bookCount: 6, round: roundChain(), last: null, ...over };
}

function chainBook(bookId: number, player: Address, digs = 0, roundId = 3n): BookChain {
  const list = (make: (bookId: number, index: number) => Hex) => Array.from({ length: digs }, (_, index) => make(bookId, index));
  return { bookId, player, roundId, digs, published: false, handles: { counted: handle(0xd000 + bookId), squares: list(squareHandle), clues: list(clueHandle), markers: list(markerHandle) } };
}

function facts(over: Partial<IslandFacts> = {}): IslandFacts {
  return {
    island: islandChain(),
    books: [],
    log: null,
    pot: { handle: POT, value: 9_000_000n, verified: true },
    marker: { handle: MARKER, value: 0, verified: true },
    lastPot: null,
    claims: [],
    solo: "ready",
    ...over,
  };
}

/** The open round's log with one pot entry ahead of each of `bookIds`, which is all the counted check reads. */
function logWith(bookIds: number[]): RoundLog {
  const entries: RoundEntry[] = [{ kind: "opened", pot: handle(0x7000), block: 1_000n, logIndex: 0, tx: hash(1) }];
  bookIds.forEach((bookId, i) => entries.push({ kind: "book", bookId, player: ME, pot: handle(0x7000 + bookId), block: 1_001n + BigInt(i), logIndex: 0, tx: hash(2 + i) }));
  return { roundId: 3n, entries, complete: true, scannedTo: 2_000n };
}

function signedIn(own: OwnBook[] = [], permit = true): IslandState {
  let s = step(initialIslandState, { type: "player", player: ME, ready: true });
  s = step(s, { type: "permit-known", has: permit });
  return step(s, { type: "books", roundId: 3n, books: own });
}

type World = {
  clues?: Record<string, number>;
  markers?: Record<string, number>;
  counted?: Record<number, boolean | null>;
  nextBook?: number;
  balance?: bigint;
  payout?: bigint;
  winner?: Address;
  deferred?: boolean;
  settleErrors?: { code: string; resend: boolean }[];
  fail?: Partial<Record<IslandAction["kind"] | "clue" | "marker", string>>;
};

type Seen = IslandAction[];

function answer(action: IslandAction, f: IslandFacts, w: World): IslandEvent {
  const failed = (code: string, resend = false): IslandEvent => ({ type: "failed", action, code, message: `fixed line for ${code}`, resend });
  const key = action.kind === "open" && (action.value.kind === "clue" || action.value.kind === "marker") ? action.value.kind : action.kind;
  const planned = w.fail?.[key];
  if (planned !== undefined) return failed(planned);
  switch (action.kind) {
    case "permit":
      return { type: "permit-granted" };
    case "outfit":
      return { type: "outfitted", block: 2_010n };
    case "buy": {
      const bookId = w.nextBook ?? 7;
      w.nextBook = bookId + 1;
      return { type: "bought", roundId: f.island!.openRoundId, bookId, block: 2_020n };
    }
    case "count":
      return { type: "counted", bookId: action.bookId, counted: w.counted?.[action.bookId] ?? true };
    case "dig": {
      const index = action.shovel - 1;
      return { type: "dug", bookId: action.bookId, index, square: action.square, squareHandle: squareHandle(action.bookId, index), clueHandle: clueHandle(action.bookId, index), markerHandle: markerHandle(action.bookId, index), hash: hash(0x100 + index), block: 2_030n };
    }
    case "open": {
      const value = action.value;
      if (value.kind === "clue") return { type: "opened", value, amount: BigInt(w.clues?.[`${value.bookId}.${value.index}`] ?? 1) };
      if (value.kind === "marker") return { type: "opened", value, amount: BigInt(w.markers?.[`${value.bookId}.${value.index}`] ?? 0), proof: PROOF };
      if (value.kind === "balance") return { type: "opened", value, amount: w.balance ?? 95_000_000n };
      return { type: "opened", value, amount: w.payout ?? 13_500_000n };
    }
    case "settle": {
      const error = w.settleErrors?.shift();
      if (error !== undefined) return error.code === "RoundNotOpen" ? { type: "settled-elsewhere", roundId: action.place.roundId } : failed(error.code, error.resend);
      const winner = w.winner ?? ME;
      return { type: "settled", roundId: action.place.roundId, winningBook: action.winningBook ?? 8, winner, deferred: w.deferred ?? false, payoutHandle: handle(0x5000), block: 2_040n };
    }
    case "claim":
      return { type: "claimed", roundId: action.roundId, payoutHandle: handle(0x5001), block: 2_050n };
    case "open-round":
      return { type: "round-opened" };
  }
}

/** Answers every action the engine asks for, the way the chain and the relayer would, until it waits. */
function drive(start: IslandState, f: IslandFacts, w: World = {}, seen: Seen = []): IslandState {
  let s = start;
  for (let n = 0; n < 100; n++) {
    const action = nextAction(s, f);
    if (action === null) return s;
    seen.push(action);
    s = step(s, { type: "begin", action });
    s = step(s, answer(action, f, w));
  }
  throw new Error("the engine never settled");
}

const press = (s: IslandState, p: IslandPress, f: IslandFacts) => step(s, { type: "press", press: p, facts: f });
const kindsOf = (seen: Seen) => seen.map((a) => (a.kind === "open" ? `open ${a.value.kind}` : a.kind));

test("a visitor who is not signed in sees the round and is asked for nothing", () => {
  const f = facts({ books: [chainBook(5, RIVAL, 2)] });
  const view = viewOf(initialIslandState, f);
  assert.equal(view.phase, "signed-out");
  assert.deepEqual(view.round, { id: 3n, books: 0, openBlock: 1_000n, pot: { value: 9_000_000n, verified: true }, sponsored: 0n, found: { value: 0, verified: true } });
  assert.deepEqual(view.field, [{ bookId: 5, player: RIVAL, digs: 2, mine: false }]);
  assert.deepEqual([view.canBuy, view.canDig, view.canSettle, view.canOpenRound], [false, false, false, false]);
  assert.equal(nextAction(initialIslandState, f), null);
  // A press before sign-in changes nothing.
  assert.equal(press(initialIslandState, { kind: "buy" }, f), initialIslandState);
  assert.equal(phaseOf(initialIslandState, facts({ island: null })), "loading");
});

test("all that is shown of another player's book is who bought it and how many digs it made", () => {
  const view = viewOf(signedIn(), facts({ books: [chainBook(5, RIVAL, 3), chainBook(6, ME, 1)] }));
  assert.deepEqual(view.field.map((book) => Object.keys(book).sort()), [["bookId", "digs", "mine", "player"], ["bookId", "digs", "mine", "player"]]);
  assert.deepEqual(view.field.map((book) => book.mine), [false, true]);
});

test("a pot or a marker is shown only against the handle it was opened for", () => {
  const moved = facts({ island: islandChain({ round: roundChain({ handles: { treasure: handle(1), marker: handle(0x9102), pot: handle(0x9101) } }) }) });
  const view = viewOf(signedIn(), moved);
  assert.deepEqual([view.round?.pot, view.round?.found], [null, null]);
});

test("buying a book: one press, one send, then the public check that it was counted, then the balance", () => {
  const seen: Seen = [];
  let s = signedIn();
  assert.deepEqual([phaseOf(s, facts()), viewOf(s, facts()).canBuy], ["ready", true]);
  s = press(s, { kind: "buy" }, facts());
  // The pots on either side of the new book are not in the log yet: the book is bought, not counted.
  s = drive(s, facts(), {}, seen);
  assert.deepEqual(kindsOf(seen), ["buy"]);
  assert.deepEqual(viewOf(s, facts()).books, [{ bookId: 7, counted: null, digs: [], shovelsLeft: 6 }]);
  assert.equal(viewOf(s, facts()).status, "Book 7: six shovels");

  const withLog = facts({ log: logWith([7]) });
  s = drive(s, withLog, {}, seen);
  assert.deepEqual(kindsOf(seen), ["buy", "count", "open balance"]);
  assert.deepEqual(seen[1], { kind: "count", bookId: 7, before: handle(0x7000), after: handle(0x7007) });
  const view = viewOf(s, withLog);
  assert.deepEqual([view.books[0]!.counted, view.balance, view.phase, view.activeBook], [true, 95_000_000n, "digging", 7]);
});

test("a book that was not counted says so, is never dug by default, and leaves the buy on offer", () => {
  const f = facts({ log: logWith([7]) });
  let s = press(signedIn(), { kind: "buy" }, f);
  s = drive(s, f, { counted: { 7: false } });
  // The line outlives the balance read that follows it.
  const view = viewOf(s, f);
  assert.equal(view.status, "This book was not counted. Your 5 cUSDT came back.");
  assert.deepEqual([view.books[0]!.counted, view.activeBook, view.phase, view.canBuy, view.canDig], [false, null, "ready", true, false]);
});

test("a counted check that cannot be made leaves the book bought, without an error, until the player retries", () => {
  const f = facts({ log: logWith([7]) });
  const seen: Seen = [];
  let s = press(signedIn(), { kind: "buy" }, f);
  s = drive(s, f, { fail: { count: "relayer-slow" } }, seen);
  assert.deepEqual([kindsOf(seen), s.error, viewOf(s, f).books[0]!.counted], [["buy", "count"], null, null]);
  s = drive(press(s, { kind: "retry" }, f), f, {}, seen);
  assert.deepEqual([kindsOf(seen).slice(2), viewOf(s, f).books[0]!.counted], [["count", "open balance"], true]);
});

test("no book is sold while new books are paused, while no round is open, or into a round already won", () => {
  const paused = facts({ island: islandChain({ paused: true }) });
  const noRound = facts({ island: islandChain({ openRoundId: 0n, round: null }) });
  const won = facts({ marker: { handle: MARKER, value: 5, verified: true } });
  for (const f of [paused, noRound, won]) {
    const s = signedIn();
    assert.equal(viewOf(s, f).canBuy, false);
    assert.equal(press(s, { kind: "buy" }, f), s);
  }
  assert.deepEqual([phaseOf(signedIn(), noRound), phaseOf(signedIn(), won)], ["no-round", "won"]);
  // An unverified marker proves nothing either way: the buy stays, and the send's own check decides.
  const unverified = facts({ marker: { handle: MARKER, value: 5, verified: false } });
  assert.equal(viewOf(signedIn(), unverified).canBuy, true);
});

test("a dig is one send; its clue opens, then the marker stored against it, and only then may the next dig go", () => {
  const f = facts();
  const seen: Seen = [];
  let s = signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]);
  assert.equal(viewOf(s, f).canDig, true);
  s = press(s, { kind: "dig", square: 12 }, f);
  assert.equal(viewOf(s, f).canDig, false);
  let action = nextAction(s, f)!;
  assert.deepEqual(action, { kind: "dig", bookId: 7, square: 12, shovel: 1 });
  s = step(s, { type: "begin", action });
  s = step(s, { type: "progress", status: "Digging", dig: "sending" });
  assert.deepEqual(viewOf(s, f).books[0]!.digs.map((d) => [d.index, d.square, d.status]), [[0, 12, "sending"]]);
  assert.equal(phaseOf(s, f), "busy");
  s = step(s, answer(action, f, {}));
  // The dig has landed but nothing is read yet: a second dig must wait.
  assert.equal(press(s, { kind: "dig", square: 13 }, f), s);
  action = nextAction(s, f)!;
  assert.deepEqual(action, { kind: "open", value: { kind: "clue", bookId: 7, index: 0, handle: clueHandle(7, 0) } });
  s = drive(s, f, { clues: { "7.0": 3 } }, seen);
  assert.deepEqual(kindsOf(seen), ["open clue", "open marker"]);
  const dig = viewOf(s, f).books[0]!.digs[0]!;
  assert.deepEqual([dig.square, dig.clue, dig.marker, dig.status, dig.txHash, dig.clueHandle], [12, 3, 0, "done", hash(0x100), clueHandle(7, 0)]);
  assert.deepEqual([phaseOf(s, f), viewOf(s, f).canDig, viewOf(s, f).books[0]!.shovelsLeft], ["digging", true, 5]);
});

test("a dig that storage shows before its own send reports back is listed once, on the square the player chose", () => {
  const f = facts();
  let s = signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]);
  s = press(s, { kind: "dig", square: 12 }, f);
  const action = nextAction(s, f)!;
  s = step(s, { type: "begin", action });
  s = step(s, { type: "progress", status: "Waiting for the dig to settle", dig: "settling" });
  s = step(s, { type: "books", roundId: 3n, books: [{ chain: chainBook(7, ME, 1), squares: [], counted: null }] });
  const book = viewOf(s, f).books[0]!;
  assert.deepEqual(book.digs.map((d) => [d.index, d.square, d.status]), [[0, 12, "opening"]]);
  assert.equal(book.shovelsLeft, 5);
  s = step(s, answer(action, f, {}));
  assert.deepEqual(viewOf(s, f).books[0]!.digs.map((d) => [d.index, d.square, d.status]), [[0, 12, "opening"]]);
});

test("the finder's page closes the round by itself with the place, the winning book and the proof of that dig", () => {
  const f = facts();
  const seen: Seen = [];
  let s = signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]);
  s = press(s, { kind: "dig", square: 12 }, f);
  s = drive(s, f, { clues: { "7.0": 5 }, markers: { "7.0": 7 }, payout: 13_500_000n }, seen);
  assert.deepEqual(kindsOf(seen), ["dig", "open clue", "open marker", "settle", "open payout", "open balance"]);
  assert.deepEqual(seen[3], {
    kind: "settle",
    place: { roundId: 3n, bookId: 7, digIndex: 0, marker: markerHandle(7, 0) },
    winningBook: 7,
    proof: PROOF,
    resend: false,
  });
  assert.deepEqual(viewOf(s, f).result, { roundId: 3n, winningBook: 7, winner: ME, mine: true, deferred: false, payout: 13_500_000n });
  assert.equal(viewOf(s, f).status, "You found it: 13.5 cUSDT is in your wallet");
});

test("after a settle, facts that still call the round open are behind: nothing is offered on it until they catch up", () => {
  const f = facts();
  let s = signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]);
  s = drive(press(s, { kind: "dig", square: 12 }, f), f, { clues: { "7.0": 5 }, markers: { "7.0": 7 } });
  const view = viewOf(s, f);
  assert.deepEqual([view.phase, view.canBuy, view.canDig, view.canSettle], ["loading", false, false, false]);
  assert.equal(press(s, { kind: "buy" }, f), s);
  assert.equal(press(s, { kind: "settle" }, f), s);
  const next = facts({ island: islandChain({ openRoundId: 4n, roundCount: 4n, round: roundChain({ roundId: 4n }), last: roundChain({ stage: 2, winner: ME, winningBook: 7 }) }) });
  s = step(s, { type: "books", roundId: 4n, books: [] });
  const after = viewOf(s, next);
  assert.deepEqual([after.phase, after.canBuy, after.books.length, after.last?.mine], ["ready", true, 0, true]);
});

test("when another book found it first the page says so and offers the settle, which then reuses this dig's proof", () => {
  const f = facts();
  const seen: Seen = [];
  let s = signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]);
  s = drive(press(s, { kind: "dig", square: 12 }, f), f, { clues: { "7.0": 2 }, markers: { "7.0": 5 } }, seen);
  assert.deepEqual(kindsOf(seen), ["dig", "open clue", "open marker"]);
  assert.equal(viewOf(s, f).status, "Book 5 found the treasure first.");
  const view = viewOf(s, f);
  assert.deepEqual([view.phase, view.round?.found, view.canSettle, view.canDig, view.canBuy], ["won", { value: 5, verified: true }, true, false, false]);
  assert.equal(press(s, { kind: "dig", square: 3 }, f), s);

  s = press(s, { kind: "settle" }, f);
  assert.equal(phaseOf(s, f), "closing");
  s = drive(s, f, { winner: RIVAL }, seen);
  assert.deepEqual(seen[3], { kind: "settle", place: { roundId: 3n, bookId: 7, digIndex: 0, marker: markerHandle(7, 0) }, winningBook: 5, proof: PROOF, resend: false });
  assert.deepEqual(viewOf(s, f).result, { roundId: 3n, winningBook: 5, winner: RIVAL, mine: false, deferred: false, payout: null });
  assert.equal(viewOf(s, f).status, "Round 3: book 5 found the treasure. The pot is paid.");
  // Someone else's pot is never opened by this page.
  assert.deepEqual(kindsOf(seen).slice(4), []);
});

test("a visitor with no dig of their own settles from the newest dig in the log, and the action opens the marker", () => {
  const log: RoundLog = {
    roundId: 3n,
    complete: true,
    scannedTo: 2_000n,
    entries: [
      { kind: "opened", pot: handle(0x7000), block: 1_000n, logIndex: 0, tx: hash(1) },
      { kind: "dig", bookId: 5, digIndex: 2, clue: clueHandle(5, 2), marker: MARKER, block: 1_500n, logIndex: 0, tx: hash(2) },
    ],
  };
  const f = facts({ log, marker: { handle: MARKER, value: 5, verified: true } });
  let s = signedIn();
  assert.equal(viewOf(s, f).canSettle, true);
  s = press(s, { kind: "settle" }, f);
  assert.deepEqual(nextAction(s, f), { kind: "settle", place: { roundId: 3n, bookId: 5, digIndex: 2, marker: MARKER }, winningBook: null, proof: null, resend: false });
  // Without a verified marker above 0 there is nothing to settle, and without a log no place to point at.
  assert.equal(viewOf(signedIn(), facts({ log })).canSettle, false);
  assert.equal(viewOf(signedIn(), facts({ log, marker: { handle: MARKER, value: 5, verified: false } })).canSettle, false);
  assert.equal(viewOf(signedIn(), facts({ marker: { handle: MARKER, value: 5, verified: true } })).canSettle, false);
});

test("a settle that runs out of gas is sent once more on its own, then waits for the player", () => {
  const f = facts();
  const seen: Seen = [];
  const dug = drive(press(signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]), { kind: "dig", square: 12 }, f), f, { markers: { "7.0": 5 } });
  let s = press(dug, { kind: "settle" }, f);
  s = drive(s, f, { winner: RIVAL, settleErrors: [{ code: "PayoutOutOfGas", resend: true }] }, seen);
  assert.deepEqual(seen.map((a) => (a.kind === "settle" ? a.resend : null)), [false, true]);
  assert.equal(viewOf(s, f).result?.winningBook, 5);

  const twice: Seen = [];
  s = drive(press(dug, { kind: "settle" }, f), f, { settleErrors: [{ code: "PayoutOutOfGas", resend: true }, { code: "PayoutOutOfCompute", resend: true }] }, twice);
  assert.equal(twice.length, 2);
  assert.deepEqual([phaseOf(s, f), s.error], ["closing", { code: "PayoutOutOfCompute", message: "Closing the round did not go through. Try again in a minute." }]);
  assert.equal(nextAction(s, f), null);
  s = drive(press(s, { kind: "retry" }, f), f, { winner: RIVAL }, twice);
  assert.deepEqual([twice.length, viewOf(s, f).result?.roundId], [3, 3n]);
});

test("a settle someone else sent first ends quietly, with no error and no second send", () => {
  const f = facts();
  const seen: Seen = [];
  let s = drive(press(signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]), { kind: "dig", square: 12 }, f), f, { markers: { "7.0": 5 } });
  s = drive(press(s, { kind: "settle" }, f), f, { settleErrors: [{ code: "RoundNotOpen", resend: false }] }, seen);
  assert.deepEqual([seen.length, s.error, s.wantSettle, viewOf(s, f).phase, viewOf(s, f).canSettle], [1, null, null, "loading", false]);
});

test("nothing is sent while the solo engine is sending from the same wallet, but reads carry on", () => {
  const padding = facts({ solo: "padding" });
  const seen: Seen = [];
  let s = signedIn([{ chain: chainBook(7, ME, 1), squares: [4], counted: true }]);
  s = press(s, { kind: "get-test-money" }, padding);
  s = press(s, { kind: "buy" }, padding);
  s = drive(s, padding, {}, seen);
  // The dig read back from storage opens its clue and marker; the outfit and the buy wait.
  assert.deepEqual(kindsOf(seen), ["open clue", "open marker"]);
  s = drive(s, facts(), {}, seen);
  assert.deepEqual(kindsOf(seen).slice(2, 4), ["outfit", "open balance"]);
  assert.equal(kindsOf(seen).includes("buy"), true);
  for (const phase of ["starting", "busy", "padding", "finishing", "signing-in", "loading"] as const) {
    const waiting = press(signedIn(), { kind: "get-test-money" }, facts({ solo: phase }));
    assert.equal(nextAction(waiting, facts({ solo: phase })), null, phase);
  }
});

test("after a reload the player's books come from storage: kept squares, clues to open again, markers to read", () => {
  const f = facts();
  const seen: Seen = [];
  let s = signedIn([{ chain: chainBook(7, ME, 2), squares: [4, null], counted: null }]);
  assert.deepEqual(viewOf(s, f).books[0]!.digs.map((d) => [d.index, d.square, d.clue, d.status]), [[0, 4, null, "opening"], [1, null, null, "opening"]]);
  assert.equal(viewOf(s, f).canDig, false);
  s = drive(s, f, { clues: { "7.0": 2, "7.1": 4 } }, seen);
  assert.deepEqual(kindsOf(seen), ["open clue", "open clue", "open marker", "open marker"]);
  const view = viewOf(s, f);
  assert.deepEqual(view.books[0]!.digs.map((d) => [d.clue, d.marker]), [[2, 0], [4, 0]]);
  // A real clue proves the book was counted, with no pot check at all.
  assert.deepEqual([view.books[0]!.counted, view.canDig], [true, true]);
});

test("a dig found in storage in the very block of the read keeps its clue sealed until the next read", () => {
  const log = logWith([7]);
  log.entries.push({ kind: "dig", bookId: 7, digIndex: 0, clue: clueHandle(7, 0), marker: markerHandle(7, 0), block: 2_000n, logIndex: 0, tx: hash(9) });
  const sameBlock = facts({ log });
  const seen: Seen = [];
  let s = drive(signedIn([{ chain: chainBook(7, ME, 1), squares: [4], counted: true }]), sameBlock, { clues: { "7.0": 2 } }, seen);
  assert.deepEqual(kindsOf(seen), ["open marker"]);
  assert.deepEqual(viewOf(s, sameBlock).books[0]!.digs.map((d) => [d.clue, d.status]), [[null, "opening"]]);
  assert.equal(viewOf(s, sameBlock).canDig, false);

  const nextBlock = facts({ log, island: islandChain({ readAt: 2_001n }) });
  s = drive(s, nextBlock, { clues: { "7.0": 2 } }, seen);
  assert.deepEqual(kindsOf(seen), ["open marker", "open clue"]);
  assert.deepEqual([viewOf(s, nextBlock).books[0]!.digs[0]!.clue, viewOf(s, nextBlock).canDig], [2, true]);

  // A dig this page sent has waited its two confirmations inside the send, so the same kind of read does not hold it.
  const atDigBlock = facts({ log: { ...log, entries: log.entries.map((e) => (e.kind === "dig" ? { ...e, block: 2_030n } : e)) }, island: islandChain({ readAt: 2_030n }) });
  let fresh = press(signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]), { kind: "dig", square: 12 }, atDigBlock);
  const dig = nextAction(fresh, atDigBlock)!;
  assert.equal(dig.kind, "dig");
  fresh = step(step(fresh, { type: "begin", action: dig }), answer(dig, atDigBlock, {}));
  const after = nextAction(fresh, atDigBlock);
  assert.equal(after?.kind === "open" && after.value.kind, "clue");
});

test("without a permit the clues stay sealed, the markers are still read, and one press opens the clues", () => {
  const f = facts();
  const seen: Seen = [];
  let s = drive(signedIn([{ chain: chainBook(7, ME, 1), squares: [4], counted: true }], false), f, {}, seen);
  assert.deepEqual(kindsOf(seen), ["open marker"]);
  assert.deepEqual(viewOf(s, f).books[0]!.digs.map((d) => [d.clue, d.marker]), [[null, 0]]);
  s = drive(press(s, { kind: "show-private" }, f), f, { clues: { "7.0": 1 } }, seen);
  assert.deepEqual(kindsOf(seen).slice(1), ["permit", "open clue", "open balance"]);
  assert.equal(viewOf(s, f).books[0]!.digs[0]!.clue, 1);
});

test("a second read of storage keeps what was opened, takes in new digs, and replaces a dig the chain re-wrote", () => {
  const f = facts();
  let s = drive(signedIn([{ chain: chainBook(7, ME, 1), squares: [4], counted: true }]), f, { clues: { "7.0": 3 } });
  const again = chainBook(7, ME, 2);
  s = step(s, { type: "books", roundId: 3n, books: [{ chain: again, squares: [4, 9], counted: null }] });
  assert.deepEqual(viewOf(s, f).books[0]!.digs.map((d) => [d.index, d.square, d.clue, d.status]), [[0, 4, 3, "done"], [1, 9, null, "opening"]]);
  assert.equal(viewOf(s, f).books[0]!.counted, true);

  const rewritten = chainBook(7, ME, 2);
  rewritten.handles.clues[0] = handle(0xeeee);
  s = step(s, { type: "books", roundId: 3n, books: [{ chain: rewritten, squares: [null, 9], counted: null }] });
  assert.deepEqual(viewOf(s, f).books[0]!.digs.map((d) => [d.index, d.square, d.clue, d.clueHandle]), [[0, null, null, handle(0xeeee)], [1, 9, null, clueHandle(7, 1)]]);

  // A dig this page saw land stays when an older read of storage does not show it yet.
  let fresh = signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]);
  fresh = drive(press(fresh, { kind: "dig", square: 12 }, f), f);
  fresh = step(fresh, { type: "books", roundId: 3n, books: [{ chain: chainBook(7, ME, 0), squares: [], counted: null }] });
  assert.deepEqual(viewOf(fresh, f).books[0]!.digs.map((d) => [d.index, d.square, d.clue]), [[0, 12, 1]]);
});

test("a clue that will not open is marked sealed and does not hold up the marker; retry opens it", () => {
  const f = facts();
  const seen: Seen = [];
  let s = drive(signedIn([{ chain: chainBook(7, ME, 1), squares: [4], counted: true }]), f, { fail: { clue: "sealed" } }, seen);
  assert.deepEqual(kindsOf(seen), ["open clue", "open marker"]);
  const dig = viewOf(s, f).books[0]!.digs[0]!;
  assert.deepEqual([dig.status, dig.clue, dig.marker], ["sealed", null, 0]);
  s = drive(press(s, { kind: "retry" }, f), f, { clues: { "7.0": 4 } }, seen);
  assert.deepEqual([kindsOf(seen).slice(2), viewOf(s, f).books[0]!.digs[0]!.clue, s.error], [["open clue"], 4, null]);
});

test("a marker that cannot be read blocks the next dig until a retry reads it", () => {
  const f = facts();
  let s = drive(signedIn([{ chain: chainBook(7, ME, 1), squares: [4], counted: true }]), f, { fail: { marker: "unverified" } });
  assert.deepEqual([viewOf(s, f).canDig, s.error?.code, nextAction(s, f)], [false, "unverified", null]);
  s = drive(press(s, { kind: "retry" }, f), f);
  assert.deepEqual([viewOf(s, f).canDig, viewOf(s, f).books[0]!.digs[0]!.marker], [true, 0]);
});

test("a failed dig frees the book for another try, and a book with no shovel left is never dug", () => {
  const f = facts();
  let s = press(signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]), { kind: "dig", square: 12 }, f);
  s = drive(s, f, { fail: { dig: "RoundNotOpen" } });
  assert.deepEqual([s.error?.code, viewOf(s, f).books[0]!.digs.length, viewOf(s, f).canDig], ["RoundNotOpen", 0, true]);

  const full = drive(signedIn([{ chain: chainBook(7, ME, 6), squares: [], counted: true }]), f);
  assert.deepEqual([viewOf(full, f).activeBook, viewOf(full, f).canDig, viewOf(full, f).phase], [null, false, "ready"]);
  assert.equal(press(full, { kind: "dig", square: 1, bookId: 7 }, f), full);
  for (const square of [-1, 256, 1.5, Number.NaN]) assert.equal(press(signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]), { kind: "dig", square }, f).wantDig, null);
});

test("with several books the oldest one that can still win is dug, and a press may name another", () => {
  const f = facts();
  const own: OwnBook[] = [
    { chain: chainBook(6, ME), squares: [], counted: false },
    { chain: chainBook(7, ME), squares: [], counted: true },
    { chain: chainBook(8, ME), squares: [], counted: null },
  ];
  const s = signedIn(own);
  assert.equal(viewOf(s, f).activeBook, 7);
  assert.deepEqual(press(s, { kind: "dig", square: 2 }, f).wantDig, { bookId: 7, square: 2 });
  assert.deepEqual(press(s, { kind: "dig", square: 2, bookId: 8 }, f).wantDig, { bookId: 8, square: 2 });
  // A book of an earlier round is void: it is not listed and cannot be dug.
  const old = signedIn([{ chain: chainBook(4, ME, 1, 2n), squares: [], counted: true }]);
  assert.deepEqual([viewOf(old, f).books, press(old, { kind: "dig", square: 2, bookId: 4 }, f).wantDig], [[], null]);
});

test("a pot that waits for the player is claimed on a press and the balance is opened again", () => {
  const f = facts({ claims: [2n] });
  const seen: Seen = [];
  let s = signedIn();
  assert.deepEqual(viewOf(s, f).claims, [2n]);
  s = press(s, { kind: "claim", roundId: 2n }, f);
  assert.deepEqual(viewOf(s, f).claims, []);
  s = drive(s, f, {}, seen);
  assert.deepEqual(kindsOf(seen), ["claim", "open balance"]);
  const failed = drive(press(signedIn(), { kind: "claim", roundId: 2n }, f), f, { fail: { claim: "ERC7984InvalidReceiver" } });
  assert.deepEqual([failed.wantClaim, failed.error?.code, viewOf(failed, f).claims], [null, "ERC7984InvalidReceiver", [2n]]);
});

test("a settle whose payout cUSDT refused shows the pot as waiting and opens nothing", () => {
  const f = facts();
  const seen: Seen = [];
  const s = drive(press(signedIn([{ chain: chainBook(7, ME), squares: [], counted: true }]), { kind: "dig", square: 12 }, f), f, { markers: { "7.0": 7 }, deferred: true }, seen);
  assert.equal(viewOf(s, f).status, "This pot is waiting on cUSDT");
  assert.equal(kindsOf(seen).includes("open payout"), false);
});

test("a new round is opened only on a press, only when none is open and new rounds are not paused", () => {
  const none = facts({ island: islandChain({ openRoundId: 0n, round: null }) });
  let s = signedIn();
  assert.equal(viewOf(s, none).canOpenRound, true);
  s = press(s, { kind: "open-round" }, none);
  assert.deepEqual(nextAction(s, none), { kind: "open-round" });
  for (const f of [facts(), facts({ island: islandChain({ openRoundId: 0n, round: null, paused: true }) })]) {
    const idle = signedIn();
    assert.equal(viewOf(idle, f).canOpenRound, false);
    assert.equal(press(idle, { kind: "open-round" }, f), idle);
  }
});

test("test money is minted only on the player's own press, never because a balance is short", () => {
  const f = facts({ log: logWith([7]) });
  const seen: Seen = [];
  let s = press(signedIn(), { kind: "buy" }, f);
  s = drive(s, f, { fail: { buy: "balance-short" } }, seen);
  assert.deepEqual([kindsOf(seen), s.error?.code, s.wantBuy], [["buy"], "balance-short", false]);
  assert.equal(nextAction(s, f), null);
  s = drive(press(s, { kind: "get-test-money" }, f), f, {}, seen);
  assert.deepEqual(kindsOf(seen), ["buy", "outfit", "open balance"]);
});

test("a different account drops every book, clue and opened value", () => {
  const f = facts();
  let s = drive(signedIn([{ chain: chainBook(7, ME, 1), squares: [4], counted: true }]), f, { clues: { "7.0": 3 } });
  s = drive(press(s, { kind: "show-private" }, f), f);
  assert.equal(viewOf(s, f).balance, 95_000_000n);
  const other = step(s, { type: "player", player: RIVAL, ready: true });
  assert.deepEqual(other, { ...initialIslandState, player: RIVAL, ready: true });
  assert.deepEqual(step(s, { type: "player", player: null, ready: false }), initialIslandState);
  // The same account in another letter case is the same player.
  assert.equal(step(s, { type: "player", player: ME.toUpperCase().replace("0X", "0x") as Address, ready: true }).books.length, 1);
});

test("a round's public deposits are added up only from a complete log of that round", () => {
  const log = logWith([7]);
  log.entries.push({ kind: "sponsor", sponsor: RIVAL, amount: 100_000_000n, pot: handle(0x7100), block: 1_010n, logIndex: 0, tx: hash(20) });
  log.entries.push({ kind: "sponsor", sponsor: ME, amount: 2_500_000n, pot: handle(0x7101), block: 1_011n, logIndex: 0, tx: hash(21) });
  const sponsored = (f: IslandFacts) => viewOf(initialIslandState, f).round?.sponsored;
  assert.equal(sponsored(facts({ log })), 102_500_000n);
  assert.equal(sponsored(facts({ log: logWith([7]) })), 0n);
  assert.equal(sponsored(facts({ log: { ...log, complete: false } })), 0n);
  assert.equal(sponsored(facts({ log: { ...log, roundId: 2n } })), 0n);
  assert.equal(sponsored(facts()), 0n);
});
