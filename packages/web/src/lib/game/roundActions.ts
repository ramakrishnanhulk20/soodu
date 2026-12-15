import { type Address, type Hex, isAddressEqual } from "viem";
import type { RoundChain } from "./island.ts";
import type { GamePhase } from "./machine.ts";

/*
 * Revealing a finished island round and publishing a book of it, as a pure reducer in the shape of huntActions.ts:
 * `step` folds an event into the state, `nextAction` says what the hook must carry out next, and `viewOf` is what
 * a screen shows. Every phase change lives here; useRoundActions.ts only carries out what this decides
 * (ARCHITECTURE j8). A round has many books, so a publish names the book.
 */

export type RoundActionPhase = "idle" | "signing-in" | "revealing" | "publishing" | "done" | "failed";

/** A book of the round as the screen last read it. */
export type RoundBook = { bookId: number; player: Address; published: boolean };

export type RoundActionView = {
  phase: RoundActionPhase;
  /** A fixed line while working, null otherwise. */
  step: string | null;
  /** A Privy session with a wallet exists on this device. */
  signedIn: boolean;
  /** Stage 2 with readAt at or past revealAt, or stage 3. */
  canReveal: boolean;
  /** The books the signed-in wallet may publish now: its own in this round, not yet published, at stage 3 or 4. */
  canPublish: number[];
  /** The book a publish is working on, null otherwise. */
  publishing: number | null;
  /** Fixed messages only (threat model C8.1). */
  error: { code: string; message: string } | null;
};

export type RoundActions = { reveal: () => void; publish: (bookId: number) => void; retry: () => void };

/**
 * What the hook knows from outside at one moment: the round and its books as the screen last read them, the play
 * engine's phase, whether the island engine is sending from this wallet, and the signed-in wallet.
 */
export type RoundFacts = { chain: RoundChain; books: readonly RoundBook[]; engine: GamePhase; islandSending: boolean; wallet: Address | null };

export type RoundAction =
  | { kind: "sign-in" }
  | { kind: "request"; roundId: bigint }
  | { kind: "open"; roundId: bigint; treasureHandle: Hex }
  | { kind: "confirm"; roundId: bigint; square: number; proof: Hex }
  | { kind: "publish"; bookId: number }
  | { kind: "notify" };

export type RoundPress = { kind: "reveal" } | { kind: "publish"; bookId: number } | { kind: "retry" };

export type RoundEvent =
  | { type: "press"; press: RoundPress; facts: RoundFacts }
  | { type: "engine"; phase: GamePhase; signedIn: boolean }
  | { type: "begin"; action: RoundAction }
  /** The in-flight action's transaction has gone to Privy. */
  | { type: "sending" }
  | { type: "requested"; treasureHandle: Hex }
  | { type: "opened"; square: number; proof: Hex; verified: boolean }
  /** TreasureRevealed landed, or someone else's confirm did first. */
  | { type: "confirmed" }
  /** BookPublished landed, or the book was already published. */
  | { type: "published" }
  | { type: "notified" }
  | { type: "failed"; action: RoundAction; code: string; message: string };

type Run = {
  kind: "reveal" | "publish";
  roundId: bigint;
  /** The book of a publish, null on a reveal. */
  bookId: number | null;
  /** The guest wallet is still being made: set by a press while signed out, cleared when the first send begins. */
  signingIn: boolean;
  /** asked: playAsGuest was called; left: the engine has since left signed-out, so a return to it means the guest failed. */
  guest: "none" | "asked" | "left";
  treasureHandle: Hex | null;
  opened: { square: number; proof: Hex } | null;
  landed: boolean;
  done: boolean;
};

export type RoundActionState = {
  run: Run | null;
  inFlight: RoundAction | null;
  sending: boolean;
  /** The press a refusal or failure answered, so retry() can repeat it. */
  last: Exclude<RoundPress, { kind: "retry" }> | null;
  error: { code: string; message: string } | null;
};

export const initialRoundState: RoundActionState = { run: null, inFlight: null, sending: false, last: null, error: null };

const LINES = {
  guest: "Making your guest wallet",
  request: "Asking for the reveal",
  open: "Opening the treasure",
  check: "Checking Zama's signatures",
  save: "Saving it on chain",
  publish: "Publishing your book",
} as const;

const BLOCK_SECONDS = 12;
const NOT_PLAYER = { code: "not-player", message: "Only this book's player can publish it." };
const UNVERIFIED = { code: "unverified", message: "Zama's signatures did not check out, so the treasure was not saved." };
const GUEST_FAILED = { code: "guest-failed", message: "Signing in as a guest did not work. Try again." };
const NOT_SETTLED = { code: "NotSettled", message: "This round is still being played." };
const NOT_REVEALED = { code: "NotRevealed", message: "You can publish once the round's treasure is being revealed." };
const NO_SUCH_BOOK = { code: "UnknownBook", message: "That book is not in this round." };

/*
 * The engine phases in which the play engine waits on the player instead of sending. Two sponsored sends from one
 * wallet at once would both take the wallet's next user-operation nonce, so the hook sends only in these, and only
 * while the island engine is not sending either.
 */
const ENGINE_IDLE: ReadonlySet<GamePhase> = new Set<GamePhase>(["ready", "finished", "paused", "digging", "needs-square"]);

function working(state: RoundActionState): boolean {
  return state.run !== null && !state.run.done && state.error === null;
}

function canRevealChain(chain: RoundChain): boolean {
  if (chain.stage === 3) return true;
  return chain.stage === 2 && chain.revealAt !== null && chain.readAt >= chain.revealAt;
}

/** The wait left, from the block the round was read at. Built from chain numbers only, never from an error's text. */
function tooEarly(chain: RoundChain): { code: string; message: string } {
  const blocks = chain.revealAt === null ? 0n : chain.revealAt - chain.readAt;
  const minutes = Math.max(1, Math.ceil((Number(blocks) * BLOCK_SECONDS) / 60));
  return { code: "too-early", message: minutes === 1 ? "The treasure opens in about a minute." : `The treasure opens in about ${minutes} minutes.` };
}

/** viem's isAddressEqual parses both sides the same way, so letter case never decides who the player is. */
function ownsBook(facts: RoundFacts, book: RoundBook): boolean {
  return facts.wallet !== null && isAddressEqual(facts.wallet, book.player);
}

function newRun(kind: Run["kind"], roundId: bigint, bookId: number | null, signingIn: boolean, treasureHandle: Hex | null): Run {
  return { kind, roundId, bookId, signingIn, guest: "none", treasureHandle, opened: null, landed: false, done: false };
}

function pressReveal(state: RoundActionState, facts: RoundFacts): RoundActionState {
  const chain = facts.chain;
  if (chain.stage === 4) return state;
  const base: RoundActionState = { ...initialRoundState, last: { kind: "reveal" } };
  if (chain.stage === 1) return { ...base, error: NOT_SETTLED };
  if (!canRevealChain(chain)) return { ...base, error: tooEarly(chain) };
  // At stage 3 someone already asked: the handle storage holds is the one anyone may now open.
  const treasureHandle = chain.stage === 3 ? chain.handles.treasure : null;
  return { ...base, run: newRun("reveal", chain.roundId, null, facts.wallet === null, treasureHandle) };
}

function pressPublish(state: RoundActionState, facts: RoundFacts, bookId: number): RoundActionState {
  const chain = facts.chain;
  const book = facts.books.find((candidate) => candidate.bookId === bookId);
  if (book?.published === true) return state;
  const base: RoundActionState = { ...initialRoundState, last: { kind: "publish", bookId } };
  if (book === undefined) return { ...base, error: NO_SUCH_BOOK };
  if (!ownsBook(facts, book)) return { ...base, error: NOT_PLAYER };
  if (chain.stage !== 3 && chain.stage !== 4) return { ...base, error: NOT_REVEALED };
  return { ...base, run: newRun("publish", chain.roundId, bookId, false, null) };
}

function pressed(state: RoundActionState, press: Exclude<RoundPress, { kind: "retry" }>, facts: RoundFacts): RoundActionState {
  return press.kind === "reveal" ? pressReveal(state, facts) : pressPublish(state, facts, press.bookId);
}

function retried(state: RoundActionState, facts: RoundFacts): RoundActionState {
  if (state.error === null) return state;
  const run = state.run;
  if (run !== null && !run.done) {
    return { ...state, error: null, run: run.signingIn ? { ...run, guest: "none" } : run };
  }
  if (state.last === null) return { ...state, error: null };
  return pressed({ ...initialRoundState, last: state.last }, state.last, facts);
}

function finished(state: RoundActionState, kind: RoundAction["kind"], change: (run: Run) => Run): RoundActionState {
  if (state.run === null || state.inFlight?.kind !== kind) return state;
  return { ...state, inFlight: null, sending: false, run: change(state.run) };
}

/** Folds one event into the state. Pure: the same state and event always give the same new state. */
export function step(state: RoundActionState, event: RoundEvent): RoundActionState {
  switch (event.type) {
    case "press":
      if (event.press.kind === "retry") return retried(state, event.facts);
      if (working(state)) return state;
      return pressed(state, event.press, event.facts);
    case "engine": {
      const run = state.run;
      if (run === null || !run.signingIn || state.error !== null) return state;
      if (run.guest === "asked" && event.phase !== "signed-out") return { ...state, run: { ...run, guest: "left" } };
      if (run.guest === "left" && event.phase === "signed-out" && !event.signedIn) return { ...state, error: GUEST_FAILED };
      return state;
    }
    case "begin": {
      const run = state.run;
      if (run === null) return state;
      if (event.action.kind === "sign-in") return { ...state, run: { ...run, signingIn: true, guest: "asked" } };
      return { ...state, inFlight: event.action, sending: false, run: { ...run, signingIn: false } };
    }
    case "sending":
      return state.inFlight === null ? state : { ...state, sending: true };
    case "requested":
      return finished(state, "request", (run) => ({ ...run, treasureHandle: event.treasureHandle }));
    case "opened": {
      if (!event.verified) {
        const next = finished(state, "open", (run) => run);
        return next === state ? state : { ...next, error: UNVERIFIED };
      }
      return finished(state, "open", (run) => ({ ...run, opened: { square: event.square, proof: event.proof } }));
    }
    case "confirmed":
      return finished(state, "confirm", (run) => ({ ...run, landed: true }));
    case "published":
      return finished(state, "publish", (run) => ({ ...run, landed: true }));
    case "notified":
      return finished(state, "notify", (run) => ({ ...run, done: true }));
    case "failed":
      if (state.inFlight === null) return state;
      return { ...state, inFlight: null, sending: false, error: event.code === "NotPlayer" ? NOT_PLAYER : { code: event.code, message: event.message } };
  }
}

/**
 * What the hook must carry out next, or null when it waits: for a press, for either engine, or for an action in
 * flight. Nothing here starts without a press, so a mount or a re-render never sends. A reveal pressed while
 * signed out asks for one guest only once the play engine shows signed-out, the readiness its playAsGuest needs.
 */
export function nextAction(state: RoundActionState, facts: RoundFacts): RoundAction | null {
  const run = state.run;
  if (run === null || run.done || state.error !== null || state.inFlight !== null) return null;
  if (run.landed) return { kind: "notify" };
  if (facts.wallet === null) {
    return run.signingIn && run.guest === "none" && facts.engine === "signed-out" ? { kind: "sign-in" } : null;
  }
  if (!ENGINE_IDLE.has(facts.engine) || facts.islandSending) return null;
  if (run.kind === "publish") return run.bookId === null ? null : { kind: "publish", bookId: run.bookId };
  if (run.opened !== null) return { kind: "confirm", roundId: run.roundId, square: run.opened.square, proof: run.opened.proof };
  if (run.treasureHandle !== null) return { kind: "open", roundId: run.roundId, treasureHandle: run.treasureHandle };
  return { kind: "request", roundId: run.roundId };
}

function phaseOf(state: RoundActionState): RoundActionPhase {
  const run = state.run;
  if (state.error !== null) return "failed";
  if (run === null) return "idle";
  if (run.done) return "done";
  if (run.signingIn) return "signing-in";
  return run.kind === "reveal" ? "revealing" : "publishing";
}

function stepOf(state: RoundActionState): string | null {
  const run = state.run;
  if (run === null || !working(state)) return null;
  if (run.signingIn) return LINES.guest;
  if (run.kind === "publish") return LINES.publish;
  if (run.landed || (state.inFlight?.kind === "confirm" && state.sending)) return LINES.save;
  if (run.opened !== null) return LINES.check;
  if (run.treasureHandle !== null) return LINES.open;
  return LINES.request;
}

export function viewOf(state: RoundActionState, facts: RoundFacts): RoundActionView {
  const chain = facts.chain;
  const run = state.run;
  const revealing = chain.stage === 3 || chain.stage === 4;
  return {
    phase: phaseOf(state),
    step: stepOf(state),
    signedIn: facts.wallet !== null,
    canReveal: canRevealChain(chain),
    canPublish: revealing ? facts.books.filter((book) => !book.published && ownsBook(facts, book)).map((book) => book.bookId) : [],
    publishing: run !== null && run.kind === "publish" && working(state) ? run.bookId : null,
    error: state.error,
  };
}
