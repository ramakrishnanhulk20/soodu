import { type Address, type Hex, isAddressEqual } from "viem";
import { type BookChain, type IslandChain, type RoundLog, type SettlePlace, SHOVELS, UNCOUNTED_CLUE, potsAround, settlePlace } from "./island.ts";
import { type DigStatus, type GamePhase, formatCusdt } from "./machine.ts";
import type { Checked } from "./reveal.ts";

/*
 * The island's rules for one player as a pure reducer, in the shape of machine.ts: `step` folds an event into the
 * state, `nextAction` says what the engine must do next, and `viewOf` is what a screen shows. The public side of
 * the island (the round, its books, the pot and the marker) arrives as `facts`, read by anyone with no sign-in;
 * this file adds what only the signed-in player has: their books, their clues and their sends. Every rule of
 * ARCHITECTURE j4 to j7 and j13 lives here; islandActions.ts only carries out what this decides.
 */

/** A public value as last opened, with the handle it belongs to, so a value is never shown against a newer handle. */
export type Opened<T> = { handle: Hex; value: T; verified: boolean };

export type IslandFacts = {
  /** Null until the first read. */
  island: IslandChain | null;
  /** Every book of the open round, as storage holds it. */
  books: readonly BookChain[];
  /** The open round's events, checked against storage. */
  log: RoundLog | null;
  pot: Opened<bigint> | null;
  marker: Opened<number> | null;
  /** The pot the newest finished round paid. */
  lastPot: Opened<bigint> | null;
  /** Rounds the signed-in player won whose pot cUSDT has not paid yet (j7). */
  claims: readonly bigint[];
  /** The solo engine's phase: this wallet's sends wait while that engine is sending. */
  solo: GamePhase;
};

export type IslandPhase = "loading" | "signed-out" | "no-round" | "busy" | "closing" | "won" | "digging" | "ready";

export type IslandDigView = {
  index: number;
  square: number | null;
  clue: number | null;
  /** The round's marker as it stood after this dig: 0, or the winning book. Null until read. */
  marker: number | null;
  status: DigStatus;
  squareHandle: Hex | null;
  clueHandle: Hex | null;
  txHash: Hex | null;
};

export type IslandBookView = {
  bookId: number;
  /** Null means bought and not yet checked: never shown as counted (j13 rule 9). */
  counted: boolean | null;
  digs: IslandDigView[];
  shovelsLeft: number;
};

export type IslandView = {
  phase: IslandPhase;
  status: string | null;
  error: { code: string; message: string } | null;
  player: Address | null;
  hasPermit: boolean;
  balance: bigint | null;
  paused: boolean;
  round: {
    id: bigint;
    books: number;
    openBlock: bigint;
    pot: Checked<bigint> | null;
    /** What public deposits added to this pot, counted only when the round's events account for the stored pot. */
    sponsored: bigint;
    /** The winning book once a verified marker names one, 0 while the treasure is buried, null until read. */
    found: Checked<number> | null;
  } | null;
  /** Who bought books in the open round and how many digs each has made: all that is public about them. */
  field: { bookId: number; player: Address; digs: number; mine: boolean }[];
  books: IslandBookView[];
  /** The book the next dig uses. */
  activeBook: number | null;
  canBuy: boolean;
  canDig: boolean;
  canSettle: boolean;
  canOpenRound: boolean;
  result: { roundId: bigint; winningBook: number; winner: Address; mine: boolean; deferred: boolean; payout: bigint | null } | null;
  last: { roundId: bigint; winningBook: number; winner: Address | null; mine: boolean; payoutPending: boolean; pot: Checked<bigint> | null } | null;
  /** Rounds whose pot waits for this player: each gets a claim button. */
  claims: bigint[];
};

export type IslandActions = {
  showPrivate(): void;
  getTestMoney(): void;
  buy(): void;
  dig(square: number, bookId?: number): void;
  settle(): void;
  claim(roundId: bigint): void;
  openRound(): void;
  retry(): void;
  dismiss(): void;
};

export type IslandValue =
  | { kind: "balance"; afterBlock: bigint | null }
  | { kind: "clue"; bookId: number; index: number; handle: Hex }
  | { kind: "marker"; bookId: number; index: number; handle: Hex }
  | { kind: "payout"; handle: Hex; afterBlock: bigint };

export type IslandAction =
  | { kind: "permit" }
  | { kind: "outfit" }
  | { kind: "buy"; afterBlock: bigint | null }
  | { kind: "count"; bookId: number; before: Hex; after: Hex }
  | { kind: "dig"; bookId: number; square: number; shovel: number }
  | { kind: "open"; value: IslandValue }
  /** `winningBook` and `proof` are set when this page already opened the marker; otherwise the action opens it. */
  | { kind: "settle"; place: SettlePlace; winningBook: number | null; proof: Hex | null; resend: boolean }
  | { kind: "claim"; roundId: bigint }
  | { kind: "open-round" };

export type IslandPress =
  | { kind: "show-private" }
  | { kind: "get-test-money" }
  | { kind: "buy" }
  | { kind: "dig"; square: number; bookId?: number }
  | { kind: "settle" }
  | { kind: "claim"; roundId: bigint }
  | { kind: "open-round" }
  | { kind: "retry" }
  | { kind: "dismiss" };

/** One of the player's books in the open round as storage holds it, with what this device kept for it. */
export type OwnBook = { chain: BookChain; squares: (number | null)[]; counted: boolean | null };

export type IslandEvent =
  | { type: "player"; player: Address | null; ready: boolean }
  | { type: "permit-known"; has: boolean }
  | { type: "books"; roundId: bigint; books: OwnBook[] }
  | { type: "press"; press: IslandPress; facts: IslandFacts }
  | { type: "progress"; status: string; dig?: DigStatus }
  | { type: "begin"; action: IslandAction }
  | { type: "permit-granted" }
  | { type: "outfitted"; block: bigint }
  | { type: "bought"; roundId: bigint; bookId: number; block: bigint }
  | { type: "counted"; bookId: number; counted: boolean | null }
  | { type: "dug"; bookId: number; index: number; square: number; squareHandle: Hex; clueHandle: Hex; markerHandle: Hex; hash: Hex; block: bigint }
  | { type: "opened"; value: IslandValue; amount: bigint; proof?: Hex }
  | { type: "settled"; roundId: bigint; winningBook: number; winner: Address; deferred: boolean; payoutHandle: Hex | null; block: bigint }
  /** The settle met RoundNotOpen: someone closed the round first. */
  | { type: "settled-elsewhere"; roundId: bigint }
  | { type: "claimed"; roundId: bigint; payoutHandle: Hex | null; block: bigint | null }
  | { type: "round-opened" }
  | { type: "failed"; action: IslandAction; code: string; message: string; resend: boolean }
  | { type: "notice"; code: string; message: string };

type Dig = {
  index: number;
  square: number | null;
  squareHandle: Hex | null;
  clueHandle: Hex | null;
  markerHandle: Hex | null;
  txHash: Hex | null;
  clue: number | null;
  marker: number | null;
  /** The proof that came with `marker`, alone in its request: the one a settle carries. */
  markerProof: Hex | null;
  markerFailed: boolean;
  status: DigStatus;
};

type Book = {
  bookId: number;
  roundId: bigint;
  counted: boolean | null;
  countTried: boolean;
  digs: Dig[];
  /** The dig being sealed, sent or settled; it joins `digs` once its Dug event is seen. */
  pending: Dig | null;
};

type SettleWant = { place: SettlePlace; winningBook: number | null; proof: Hex | null };

type Result = {
  roundId: bigint;
  winningBook: number;
  winner: Address;
  mine: boolean;
  deferred: boolean;
  payoutHandle: Hex | null;
  payoutBlock: bigint | null;
  payout: bigint | null;
};

export type IslandState = {
  player: Address | null;
  /** The player's wallet and Zama SDK exist. */
  ready: boolean;
  hasPermit: boolean;
  /** The player's books were read from storage at least once. */
  synced: boolean;
  books: Book[];
  balance: bigint | null;
  balanceStale: boolean;
  /** The block of this page's last transaction that moved cUSDT, read at or after to skip a lagging node. */
  lastMoveBlock: bigint | null;
  wantPrivate: boolean;
  retryPrivate: boolean;
  wantBalance: boolean;
  wantOutfit: boolean;
  wantBuy: boolean;
  wantOpenRound: boolean;
  wantDig: { bookId: number; square: number } | null;
  wantSettle: SettleWant | null;
  settleFailures: number;
  wantClaim: bigint | null;
  /** The newest round this page saw closed. Facts that still call it open are behind the chain. */
  closedRound: bigint;
  result: Result | null;
  inFlight: IslandAction | null;
  /** An action that failed in a way only the player's retry() may restart. */
  stuck: IslandAction | null;
  /** The line of the action in flight. */
  status: string | null;
  /** The last outcome worth keeping on screen, shown whenever no action has a line of its own. */
  note: string | null;
  error: { code: string; message: string } | null;
};

export const initialIslandState: IslandState = {
  player: null,
  ready: false,
  hasPermit: false,
  synced: false,
  books: [],
  balance: null,
  balanceStale: true,
  lastMoveBlock: null,
  wantPrivate: false,
  retryPrivate: false,
  wantBalance: false,
  wantOutfit: false,
  wantBuy: false,
  wantOpenRound: false,
  wantDig: null,
  wantSettle: null,
  settleFailures: 0,
  wantClaim: null,
  closedRound: 0n,
  result: null,
  inFlight: null,
  stuck: null,
  status: null,
  note: null,
  error: null,
};

/** Two failed settle sends in a row, the automatic resend included, and the engine waits for the player. */
const SETTLE_TRIES = 2;

/*
 * The solo engine's phases in which it waits on the player instead of sending. Two sponsored sends from one wallet
 * at once would both take the wallet's next user-operation nonce, so the island sends only in these, as the check
 * page's reveal does.
 */
const SOLO_IDLE: ReadonlySet<GamePhase> = new Set<GamePhase>(["ready", "finished", "paused", "digging", "needs-square"]);

const LINES = {
  settle: "The treasure is found. Closing the round.",
  settleAgain: "Closing the round needs another try. Sending it again.",
  settleStuck: "Closing the round did not go through. Try again in a minute.",
  uncounted: "This book was not counted. Your 5 cUSDT came back.",
  deferred: "This pot is waiting on cUSDT",
} as const;

function sameHandle(a: Hex | null, b: Hex | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

function openRoundId(facts: IslandFacts): bigint {
  return facts.island?.openRoundId ?? 0n;
}

/** True while the facts still show as open a round this page has already seen closed: nothing is offered on it. */
function behind(state: IslandState, facts: IslandFacts): boolean {
  const id = openRoundId(facts);
  return id !== 0n && id <= state.closedRound;
}

/** The value opened for exactly this handle, or null when the handle has moved on since. */
function valueFor<T>(opened: Opened<T> | null, handle: Hex | undefined): Checked<T> | null {
  if (opened === null || handle === undefined || !sameHandle(opened.handle, handle)) return null;
  return { value: opened.value, verified: opened.verified };
}

function booksOf(state: IslandState, roundId: bigint): Book[] {
  return roundId === 0n ? [] : state.books.filter((book) => book.roundId === roundId);
}

function updateBook(state: IslandState, bookId: number, change: (book: Book) => Book): IslandState {
  return { ...state, books: state.books.map((book) => (book.bookId === bookId ? change(book) : book)) };
}

function updateDig(state: IslandState, bookId: number, index: number, change: (dig: Dig) => Dig): IslandState {
  return updateBook(state, bookId, (book) => ({ ...book, digs: book.digs.map((dig) => (dig.index === index ? change(dig) : dig)) }));
}

/**
 * The winning book as this page knows it for the open round: from the round's own marker when it was opened and
 * verified for the handle storage holds now, else from the marker stored against one of the player's own digs.
 * 0 means buried as far as is known; null means nothing verified yet.
 */
function foundIn(state: IslandState, facts: IslandFacts): Checked<number> | null {
  const round = facts.island?.round ?? null;
  if (round === null) return null;
  const own = booksOf(state, round.roundId)
    .flatMap((book) => book.digs)
    .find((dig) => dig.marker !== null && dig.marker > 0);
  if (own !== undefined && own.marker !== null) return { value: own.marker, verified: true };
  return valueFor(facts.marker, round.handles.marker);
}

function isWon(state: IslandState, facts: IslandFacts): boolean {
  const found = foundIn(state, facts);
  return found !== null && found.verified && found.value > 0;
}

/** A dig is settled for the player's purposes once its marker is read and its clue is open or cannot be opened yet. */
function digRead(state: IslandState, dig: Dig): boolean {
  if (dig.marker === null) return false;
  return dig.clue !== null || dig.status === "sealed" || !state.hasPermit;
}

function canDigBook(state: IslandState, facts: IslandFacts, book: Book): boolean {
  if (state.inFlight !== null || state.stuck !== null || state.wantDig !== null || behind(state, facts)) return false;
  if (book.roundId !== openRoundId(facts) || book.pending !== null || book.digs.length >= SHOVELS) return false;
  if (!book.digs.every((dig) => digRead(state, dig))) return false;
  return !isWon(state, facts);
}

/** The book the next dig uses: the oldest of the player's books in the open round with a shovel left that can still win. */
function activeBook(state: IslandState, facts: IslandFacts): Book | null {
  return booksOf(state, openRoundId(facts)).find((book) => book.counted !== false && book.digs.length + (book.pending === null ? 0 : 1) < SHOVELS) ?? null;
}

/** Where this page can point a settle, with the proof when one of the player's own digs already holds it. */
function settleWantFrom(state: IslandState, facts: IslandFacts): SettleWant | null {
  const round = facts.island?.round ?? null;
  if (round === null || behind(state, facts) || !isWon(state, facts)) return null;
  for (const book of booksOf(state, round.roundId)) {
    const dig = book.digs.find((d) => d.marker !== null && d.marker > 0 && d.markerHandle !== null && d.markerProof !== null);
    if (dig !== undefined && dig.markerHandle !== null && dig.marker !== null) {
      return { place: { roundId: round.roundId, bookId: book.bookId, digIndex: dig.index, marker: dig.markerHandle }, winningBook: dig.marker, proof: dig.markerProof };
    }
  }
  const place = facts.log === null ? null : settlePlace(round, facts.log);
  return place === null ? null : { place, winningBook: null, proof: null };
}

function resultLine(result: Result): string {
  if (result.deferred) return LINES.deferred;
  if (!result.mine) return `Round ${result.roundId}: book ${result.winningBook} found the treasure. The pot is paid.`;
  if (result.payout !== null) return `You found it: ${formatCusdt(result.payout)} cUSDT is in your wallet`;
  return `You found it. Round ${result.roundId} is closed and the pot is yours.`;
}

function statusFor(action: IslandAction): string {
  switch (action.kind) {
    case "permit":
      return "Signing your permit";
    case "outfit":
      return "Minting 100 test cUSDT";
    case "buy":
      return "Sealing your entry fee";
    case "count":
      return "Checking that your book was counted";
    case "dig":
      return "Sealing your square";
    case "settle":
      return action.resend ? LINES.settleAgain : LINES.settle;
    case "claim":
      return "Claiming the pot";
    case "open-round":
      return "Opening a new round";
    case "open":
      switch (action.value.kind) {
        case "clue":
          return "Reading your clue";
        case "marker":
          return "Checking for the treasure";
        case "balance":
          return "Opening your balance";
        case "payout":
          return "Opening your payout";
      }
  }
}

function newDig(index: number): Dig {
  return { index, square: null, squareHandle: null, clueHandle: null, markerHandle: null, txHash: null, clue: null, marker: null, markerProof: null, markerFailed: false, status: "opening" };
}

/**
 * Folds the player's books as storage holds them into what this page already knows. A dig this page opened keeps
 * its clue while storage still holds the same clue handle; a dig storage holds under another handle replaces it
 * (a reorganisation); a dig this page saw land and an older read does not show yet stays.
 */
function syncBooks(state: IslandState, roundId: bigint, own: readonly OwnBook[]): Book[] {
  const books = [...state.books];
  for (const { chain, squares, counted } of own) {
    if (chain.roundId !== roundId) continue;
    const at = books.findIndex((book) => book.bookId === chain.bookId);
    const known: Book = at >= 0 ? books[at]! : { bookId: chain.bookId, roundId: chain.roundId, counted, countTried: false, digs: [], pending: null };
    const digs: Dig[] = [];
    for (let index = 0; index < chain.digs; index++) {
      const had = known.digs.find((dig) => dig.index === index);
      const clueHandle = chain.handles.clues[index] ?? null;
      if (had !== undefined && sameHandle(had.clueHandle, clueHandle)) {
        digs.push(had);
        continue;
      }
      digs.push({
        ...newDig(index),
        square: squares[index] ?? null,
        squareHandle: chain.handles.squares[index] ?? null,
        clueHandle,
        markerHandle: chain.handles.markers[index] ?? null,
      });
    }
    for (const had of known.digs) if (had.index >= chain.digs) digs.push(had);
    const merged: Book = { ...known, counted: known.counted ?? counted, digs };
    if (at >= 0) books[at] = merged;
    else books.push(merged);
  }
  return books.sort((a, b) => a.bookId - b.bookId);
}

function onPress(state: IslandState, press: IslandPress, facts: IslandFacts): IslandState {
  if (state.player === null) return state;
  switch (press.kind) {
    case "show-private":
      return { ...state, wantPrivate: true, retryPrivate: false, wantBalance: true, error: null };
    case "get-test-money":
      return { ...state, wantOutfit: true, error: null };
    case "buy": {
      const island = facts.island;
      if (island === null || island.paused || island.openRoundId === 0n || state.wantBuy || behind(state, facts) || isWon(state, facts)) return state;
      return { ...state, wantBuy: true, result: null, note: null, error: null };
    }
    case "dig": {
      if (!Number.isInteger(press.square) || press.square < 0 || press.square > 255) return state;
      const book = press.bookId === undefined ? activeBook(state, facts) : (state.books.find((b) => b.bookId === press.bookId) ?? null);
      if (book === null || !canDigBook(state, facts, book)) return state;
      return { ...state, wantDig: { bookId: book.bookId, square: press.square }, note: null, error: null };
    }
    case "settle": {
      if (state.wantSettle !== null) return state;
      const want = settleWantFrom(state, facts);
      return want === null ? state : { ...state, wantSettle: want, settleFailures: 0, error: null };
    }
    case "claim":
      return state.wantClaim !== null ? state : { ...state, wantClaim: press.roundId, error: null };
    case "open-round": {
      const island = facts.island;
      if (island === null || island.paused || island.openRoundId !== 0n) return state;
      return { ...state, wantOpenRound: true, error: null };
    }
    case "retry": {
      let next: IslandState = { ...state, stuck: null, error: null };
      if (state.stuck?.kind === "settle") next = { ...next, settleFailures: 0 };
      if (state.retryPrivate) next = { ...next, retryPrivate: false, wantPrivate: true, wantBalance: true };
      return {
        ...next,
        books: next.books.map((book) => ({
          ...book,
          countTried: book.counted === null ? false : book.countTried,
          digs: book.digs.map((dig) => ({ ...dig, markerFailed: false, status: dig.status === "sealed" ? "opening" : dig.status })),
        })),
      };
    }
    case "dismiss":
      return state.result === null ? state : { ...state, result: null, status: null, note: null, error: null };
  }
}

function onFailed(state: IslandState, event: Extract<IslandEvent, { type: "failed" }>): IslandState {
  const error = { code: event.code, message: event.message };
  const base: IslandState = { ...state, inFlight: null, error, status: null };
  const action = event.action;
  switch (action.kind) {
    case "permit":
      return { ...base, wantPrivate: false, wantBalance: false, retryPrivate: true };
    case "outfit":
      return { ...base, wantOutfit: false };
    case "buy":
      return { ...base, wantBuy: false };
    case "count":
      // The book stays "bought": its first clue says the same thing, 7 when it was not counted.
      return updateBook({ ...base, error: null }, action.bookId, (book) => ({ ...book, countTried: true }));
    case "dig":
      return updateBook({ ...base, wantDig: null }, action.bookId, (book) => ({ ...book, pending: null }));
    case "open": {
      const value = action.value;
      if (value.kind === "clue") return updateDig(base, value.bookId, value.index, (dig) => ({ ...dig, status: "sealed" }));
      if (value.kind === "marker") return updateDig(base, value.bookId, value.index, (dig) => ({ ...dig, markerFailed: true }));
      if (value.kind === "balance") return { ...base, wantPrivate: false, wantBalance: false, retryPrivate: true, balanceStale: false, balance: null };
      return { ...base, stuck: action };
    }
    case "settle": {
      const failures = state.settleFailures + 1;
      const counted: IslandState = { ...base, settleFailures: failures };
      if (event.resend && failures < SETTLE_TRIES) return { ...counted, error: null, status: LINES.settleAgain };
      return { ...counted, stuck: action, error: event.resend ? { code: event.code, message: LINES.settleStuck } : error };
    }
    case "claim":
      return { ...base, wantClaim: null };
    case "open-round":
      return { ...base, wantOpenRound: false };
  }
}

function onOpened(state: IslandState, event: Extract<IslandEvent, { type: "opened" }>): IslandState {
  const base: IslandState = { ...state, inFlight: null, status: null };
  const value = event.value;
  if (value.kind === "balance") {
    return { ...base, balance: event.amount, balanceStale: false, wantBalance: false, wantPrivate: false, note: base.result === null ? base.note : resultLine(base.result) };
  }
  if (value.kind === "payout") {
    if (base.result === null) return base;
    const result = { ...base.result, payout: event.amount };
    return { ...base, result, balanceStale: true, wantBalance: true, note: resultLine(result) };
  }
  if (value.kind === "clue") {
    const clue = Number(event.amount);
    const withClue = updateDig(base, value.bookId, value.index, (dig) => ({ ...dig, clue, status: "done" }));
    // Only an uncounted book reads 7, and only a counted one reads 0 to 5, so a clue settles the question too.
    const counted = clue !== UNCOUNTED_CLUE;
    const next = updateBook(withClue, value.bookId, (book) => ({ ...book, counted }));
    return counted ? next : { ...next, note: LINES.uncounted };
  }
  const marker = Number(event.amount);
  const proof = event.proof ?? null;
  const withMarker = updateDig(base, value.bookId, value.index, (dig) => ({ ...dig, marker, markerProof: proof, markerFailed: false }));
  if (marker === 0) return withMarker;
  const book = withMarker.books.find((b) => b.bookId === value.bookId);
  if (book === undefined) return withMarker;
  if (marker !== value.bookId) return { ...withMarker, note: `Book ${marker} found the treasure first.` };
  // The finder's page closes the round by itself, right after the winning dig (j6).
  if (proof === null || withMarker.wantSettle !== null) return withMarker;
  return {
    ...withMarker,
    wantSettle: { place: { roundId: book.roundId, bookId: book.bookId, digIndex: value.index, marker: value.handle }, winningBook: marker, proof },
    settleFailures: 0,
    status: LINES.settle,
  };
}

/** Folds one event into the state. Pure: the same state and event always give the same new state. */
export function step(state: IslandState, event: IslandEvent): IslandState {
  switch (event.type) {
    case "player": {
      const same = state.player !== null && event.player !== null && isAddressEqual(state.player, event.player);
      // Everything that belongs to one player is dropped when the account changes or signs out (threat model C8.6).
      if (!same) return { ...initialIslandState, player: event.player, ready: event.ready };
      return { ...state, ready: event.ready };
    }
    case "permit-known":
      return { ...state, hasPermit: event.has };
    case "books": {
      if (state.player === null) return state;
      const books = syncBooks(state, event.roundId, event.books);
      const inRound = (bookId: number) => books.some((book) => book.bookId === bookId && book.roundId === event.roundId);
      const stale = state.wantSettle !== null && state.wantSettle.place.roundId !== event.roundId;
      return {
        ...state,
        synced: true,
        books,
        wantDig: state.wantDig !== null && !inRound(state.wantDig.bookId) ? null : state.wantDig,
        wantSettle: stale ? null : state.wantSettle,
        settleFailures: stale ? 0 : state.settleFailures,
      };
    }
    case "press":
      return onPress(state, event.press, event.facts);
    case "progress": {
      const next = { ...state, status: event.status };
      const digStatus = event.dig;
      const action = state.inFlight;
      if (digStatus === undefined || action?.kind !== "dig") return next;
      return updateBook(next, action.bookId, (book) => (book.pending === null ? book : { ...book, pending: { ...book.pending, status: digStatus } }));
    }
    case "begin": {
      const action = event.action;
      let next: IslandState = { ...state, inFlight: action, error: null, status: statusFor(action) };
      if (action.kind === "dig") {
        next = updateBook({ ...next, wantDig: null }, action.bookId, (book) => ({
          ...book,
          pending: { ...newDig(book.digs.length), square: action.square, status: "sealing" },
        }));
      }
      return next;
    }
    case "permit-granted":
      return { ...state, inFlight: null, hasPermit: true, status: null };
    case "outfitted":
      return { ...state, inFlight: null, wantOutfit: false, balance: null, balanceStale: true, wantBalance: state.hasPermit, lastMoveBlock: event.block, status: null, note: "100 test cUSDT added" };
    case "bought": {
      const known = state.books.some((book) => book.bookId === event.bookId);
      const books = known
        ? state.books
        : [...state.books, { bookId: event.bookId, roundId: event.roundId, counted: null, countTried: false, digs: [], pending: null }].sort((a, b) => a.bookId - b.bookId);
      return {
        ...state,
        inFlight: null,
        wantBuy: false,
        // Buying grants the permit first when the player has none.
        hasPermit: true,
        books,
        balance: null,
        balanceStale: true,
        lastMoveBlock: event.block,
        status: null,
        note: `Book ${event.bookId}: six shovels`,
      };
    }
    case "counted": {
      const next = updateBook({ ...state, inFlight: null, wantBalance: state.hasPermit }, event.bookId, (book) => ({
        ...book,
        counted: book.counted ?? event.counted,
        countTried: true,
      }));
      return { ...next, status: null, note: event.counted === false ? LINES.uncounted : next.note };
    }
    case "dug": {
      const dig: Dig = {
        ...newDig(event.index),
        square: event.square,
        squareHandle: event.squareHandle,
        clueHandle: event.clueHandle,
        markerHandle: event.markerHandle,
        txHash: event.hash,
      };
      return updateBook({ ...state, inFlight: null, status: null }, event.bookId, (book) => ({
        ...book,
        pending: null,
        digs: [...book.digs.filter((d) => d.index !== event.index), dig].sort((a, b) => a.index - b.index),
      }));
    }
    case "opened":
      return onOpened(state, event);
    case "settled": {
      const mine = state.player !== null && isAddressEqual(state.player, event.winner);
      const result: Result = {
        roundId: event.roundId,
        winningBook: event.winningBook,
        winner: event.winner,
        mine,
        deferred: event.deferred,
        payoutHandle: mine && !event.deferred ? event.payoutHandle : null,
        payoutBlock: mine && !event.deferred ? event.block : null,
        payout: null,
      };
      return {
        ...state,
        inFlight: null,
        wantSettle: null,
        settleFailures: 0,
        wantDig: null,
        closedRound: event.roundId > state.closedRound ? event.roundId : state.closedRound,
        result,
        balance: mine ? null : state.balance,
        balanceStale: mine ? true : state.balanceStale,
        lastMoveBlock: mine ? event.block : state.lastMoveBlock,
        status: null,
        note: resultLine(result),
      };
    }
    case "settled-elsewhere":
      return {
        ...state,
        inFlight: null,
        wantSettle: null,
        settleFailures: 0,
        wantDig: null,
        closedRound: event.roundId > state.closedRound ? event.roundId : state.closedRound,
        status: null,
      };
    case "claimed": {
      let result = state.result;
      if (result !== null && result.roundId === event.roundId && result.mine && event.payoutHandle !== null && event.block !== null) {
        result = { ...result, deferred: false, payoutHandle: event.payoutHandle, payoutBlock: event.block };
      }
      return {
        ...state,
        inFlight: null,
        wantClaim: null,
        result,
        balanceStale: true,
        wantBalance: state.hasPermit,
        lastMoveBlock: event.block ?? state.lastMoveBlock,
        status: null,
        note: result !== null && result.roundId === event.roundId ? resultLine(result) : state.note,
      };
    }
    case "round-opened":
      return { ...state, inFlight: null, wantOpenRound: false, status: null };
    case "failed":
      return state.inFlight === null ? state : onFailed(state, event);
    case "notice":
      return { ...state, error: { code: event.code, message: event.message } };
  }
}

/**
 * What the engine must do next, or null when it waits for the player, for the chain or for an action in flight.
 * Reads and decryptions come first and never wait: they put nothing on chain. Sends follow, one at a time, and
 * only while the solo engine is not sending from this same wallet: the settle of a found round first, then a
 * claim, the player's dig, test money, a book and a new round. Nothing here sends without a press, except the
 * finder's own settle, which `opened` queues the moment the winning marker is read.
 */
export function nextAction(state: IslandState, facts: IslandFacts): IslandAction | null {
  if (state.inFlight !== null || state.stuck !== null) return null;
  if (state.player === null || !state.ready) return null;
  if (state.wantPrivate && !state.hasPermit) return { kind: "permit" };

  const roundId = openRoundId(facts);
  const log = facts.log !== null && facts.log.roundId === roundId ? facts.log : null;
  const readAt = facts.island?.readAt ?? null;
  /*
   * j13 rule 3: a clue is opened only after two confirmations of its dig. A dig this page sent has waited already.
   * One found in storage that the round's log places in the very block of the read has a single confirmation, so
   * its clue waits for the next read.
   */
  const justMined = (dig: Dig, bookId: number): boolean =>
    dig.txHash === null && log !== null && readAt !== null && log.entries.some((e) => e.kind === "dig" && e.bookId === bookId && e.digIndex === dig.index && e.block >= readAt);
  if (state.hasPermit) {
    for (const book of state.books) {
      const sealed = book.digs.find((dig) => dig.clue === null && dig.status === "opening" && dig.clueHandle !== null && !justMined(dig, book.bookId));
      if (sealed !== undefined && sealed.clueHandle !== null) return { kind: "open", value: { kind: "clue", bookId: book.bookId, index: sealed.index, handle: sealed.clueHandle } };
    }
  }
  const mine = booksOf(state, roundId);
  for (const book of mine) {
    const unread = book.digs.find((dig) => dig.marker === null && !dig.markerFailed && dig.markerHandle !== null);
    if (unread !== undefined && unread.markerHandle !== null) return { kind: "open", value: { kind: "marker", bookId: book.bookId, index: unread.index, handle: unread.markerHandle } };
  }
  if (log !== null) {
    for (const book of mine) {
      if (book.counted !== null || book.countTried) continue;
      const pots = potsAround(log, book.bookId);
      if (pots !== null) return { kind: "count", bookId: book.bookId, ...pots };
    }
  }
  const result = state.result;
  if (result !== null && state.hasPermit && result.payout === null && result.payoutHandle !== null && result.payoutBlock !== null) {
    return { kind: "open", value: { kind: "payout", handle: result.payoutHandle, afterBlock: result.payoutBlock } };
  }
  if (state.wantBalance && state.hasPermit && state.wantSettle === null) return { kind: "open", value: { kind: "balance", afterBlock: state.lastMoveBlock } };

  if (!SOLO_IDLE.has(facts.solo) || behind(state, facts)) return null;
  const settle = state.wantSettle;
  if (settle !== null && settle.place.roundId === roundId && state.settleFailures < SETTLE_TRIES) {
    return { kind: "settle", ...settle, resend: state.settleFailures > 0 };
  }
  if (state.wantClaim !== null) return { kind: "claim", roundId: state.wantClaim };
  const dig = state.wantDig;
  if (dig !== null) {
    const book = mine.find((b) => b.bookId === dig.bookId);
    if (book !== undefined && book.pending === null && book.digs.length < SHOVELS) {
      return { kind: "dig", bookId: dig.bookId, square: dig.square, shovel: book.digs.length + 1 };
    }
  }
  if (state.wantOutfit) return { kind: "outfit" };
  const island = facts.island;
  if (island === null) return null;
  if (state.wantBuy && !island.paused && roundId !== 0n) return { kind: "buy", afterBlock: state.lastMoveBlock };
  if (state.wantOpenRound && !island.paused && roundId === 0n) return { kind: "open-round" };
  return null;
}

export function phaseOf(state: IslandState, facts: IslandFacts): IslandPhase {
  if (facts.island === null) return "loading";
  if (state.player === null) return "signed-out";
  if (!state.ready || !state.synced || behind(state, facts)) return "loading";
  const action = state.inFlight;
  if (action?.kind === "settle" || state.wantSettle !== null) return "closing";
  if (action !== null || state.books.some((book) => book.pending !== null)) return "busy";
  if (facts.island.openRoundId === 0n) return "no-round";
  if (isWon(state, facts)) return "won";
  if (activeBook(state, facts) !== null) return "digging";
  return "ready";
}

function digView(dig: Dig): IslandDigView {
  return { index: dig.index, square: dig.square, clue: dig.clue, marker: dig.marker, status: dig.status, squareHandle: dig.squareHandle, clueHandle: dig.clueHandle, txHash: dig.txHash };
}

/** The sum of a round's public deposits. An incomplete log, or one for another round, counts as none. */
function sponsoredIn(log: RoundLog | null, roundId: bigint): bigint {
  if (log === null || !log.complete || log.roundId !== roundId) return 0n;
  return log.entries.reduce((sum, entry) => (entry.kind === "sponsor" ? sum + entry.amount : sum), 0n);
}

export function viewOf(state: IslandState, facts: IslandFacts): IslandView {
  const island = facts.island;
  const round = island?.round ?? null;
  const player = state.player;
  const mine = booksOf(state, openRoundId(facts));
  const active = activeBook(state, facts);
  const signedIn = player !== null && state.ready;
  const idle = state.inFlight === null && state.stuck === null;
  const won = isWon(state, facts);
  const last = island?.last ?? null;
  const result = state.result;
  return {
    phase: phaseOf(state, facts),
    status: state.status ?? state.note,
    error: state.error,
    player,
    hasPermit: state.hasPermit,
    balance: state.balanceStale ? null : state.balance,
    paused: island?.paused ?? false,
    round:
      round === null
        ? null
        : {
            id: round.roundId,
            books: round.books,
            openBlock: round.openBlock,
            pot: valueFor(facts.pot, round.handles.pot),
            sponsored: sponsoredIn(facts.log, round.roundId),
            found: foundIn(state, facts),
          },
    field: facts.books.map((book) => ({ bookId: book.bookId, player: book.player, digs: book.digs, mine: player !== null && isAddressEqual(book.player, player) })),
    books: mine.map((book) => {
      // A read of storage can show a dig before its own send reports back. That dig is listed once, as storage
      // holds it, on the square this page chose.
      const pending = book.pending;
      const landed = pending !== null && book.digs.some((dig) => dig.index === pending.index);
      let listed = book.digs;
      if (pending !== null) listed = landed ? book.digs.map((dig) => (dig.index === pending.index ? { ...dig, square: dig.square ?? pending.square } : dig)) : [...book.digs, pending];
      const digs = listed.map(digView);
      return { bookId: book.bookId, counted: book.counted, digs, shovelsLeft: SHOVELS - digs.length };
    }),
    activeBook: active?.bookId ?? null,
    canBuy: signedIn && idle && island !== null && !island.paused && island.openRoundId !== 0n && !won && !state.wantBuy && !behind(state, facts),
    canDig: signedIn && active !== null && canDigBook(state, facts, active),
    canSettle: signedIn && idle && state.wantSettle === null && settleWantFrom(state, facts) !== null,
    canOpenRound: signedIn && idle && island !== null && !island.paused && island.openRoundId === 0n && !state.wantOpenRound,
    result: result === null ? null : { roundId: result.roundId, winningBook: result.winningBook, winner: result.winner, mine: result.mine, deferred: result.deferred, payout: result.payout },
    last:
      last === null
        ? null
        : {
            roundId: last.roundId,
            winningBook: last.winningBook,
            winner: last.winner,
            mine: player !== null && last.winner !== null && isAddressEqual(last.winner, player),
            payoutPending: last.payoutPending,
            pot: valueFor(facts.lastPot, last.handles.pot),
          },
    claims: player === null ? [] : facts.claims.filter((roundId) => roundId !== state.wantClaim),
  };
}
