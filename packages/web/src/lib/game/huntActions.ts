import { type Address, type Hex, isAddressEqual } from "viem";
import type { GamePhase } from "./machine";
import type { HuntChain } from "./reveal";

/*
 * The reveal and publish actions of the check page as a pure reducer, in the shape of machine.ts: `step` folds an
 * event into the state, `nextAction` says what the hook must carry out next, and `viewOf` is what a screen shows.
 * Every phase change lives here; useHuntActions.ts only carries out what this decides (ARCHITECTURE d9).
 */

export type HuntActionPhase = "idle" | "signing-in" | "revealing" | "publishing" | "done" | "failed";

export type HuntActionView = {
  phase: HuntActionPhase;
  /** A fixed line while working, null otherwise. */
  step: string | null;
  /** A Privy session with a wallet exists on this device. */
  signedIn: boolean;
  /** Null until known; true only when the signed-in wallet is chain.player. */
  isPlayer: boolean | null;
  /** Stage 2 with readAt at or past revealAt, or stage 3. */
  canReveal: boolean;
  /** isPlayer, stage 3 or 4, not published. */
  canPublish: boolean;
  /** Fixed messages only (threat model C8.1). */
  error: { code: string; message: string } | null;
};

export type HuntActions = { reveal: () => void; publish: () => void; retry: () => void };

/** What the hook knows from outside at one moment: the hunt as the screen last read it, the play engine's phase, the signed-in wallet. */
export type HuntFacts = { chain: HuntChain; engine: GamePhase; wallet: Address | null };

export type HuntAction =
  | { kind: "sign-in" }
  | { kind: "request"; huntId: bigint }
  | { kind: "open"; huntId: bigint; treasureHandle: Hex }
  | { kind: "confirm"; huntId: bigint; square: number; proof: Hex }
  | { kind: "publish"; huntId: bigint }
  | { kind: "notify" };

export type HuntEvent =
  | { type: "press"; press: "reveal" | "publish" | "retry"; facts: HuntFacts }
  | { type: "engine"; phase: GamePhase; signedIn: boolean }
  | { type: "begin"; action: HuntAction }
  /** The in-flight action's transaction has gone to Privy. */
  | { type: "sending" }
  | { type: "requested"; treasureHandle: Hex }
  | { type: "opened"; square: number; proof: Hex; verified: boolean }
  /** TreasureRevealed landed, or someone else's confirm did first. */
  | { type: "confirmed" }
  /** HuntPublished landed, or the hunt was already published. */
  | { type: "published" }
  | { type: "notified" }
  | { type: "failed"; action: HuntAction; code: string; message: string };

type Run = {
  kind: "reveal" | "publish";
  huntId: bigint;
  /** The guest wallet is still being made: set by a press while signed out, cleared when the first send begins. */
  signingIn: boolean;
  /** asked: playAsGuest was called; left: the engine has since left signed-out, so a return to it means the guest failed. */
  guest: "none" | "asked" | "left";
  treasureHandle: Hex | null;
  opened: { square: number; proof: Hex } | null;
  landed: boolean;
  done: boolean;
};

export type HuntActionState = {
  run: Run | null;
  inFlight: HuntAction | null;
  sending: boolean;
  /** The press a refusal or failure answered, so retry() can repeat it. */
  last: "reveal" | "publish" | null;
  error: { code: string; message: string } | null;
};

export const initialHuntState: HuntActionState = { run: null, inFlight: null, sending: false, last: null, error: null };

const LINES = {
  guest: "Making your guest wallet",
  request: "Asking for the reveal",
  open: "Opening the treasure",
  check: "Checking Zama's signatures",
  save: "Saving it on chain",
  publish: "Publishing your hunt",
} as const;

const TOO_EARLY = { code: "too-early", message: "The wait is not over yet. Try again in a minute." };
const NOT_PLAYER = "Only the player who dug this hunt can publish it.";
const UNVERIFIED = { code: "unverified", message: "Zama's signatures did not check out, so the treasure was not saved." };
const GUEST_FAILED = { code: "guest-failed", message: "Signing in as a guest did not work. Try again." };
const NOT_FINISHED = { code: "NotFinished", message: "This hunt is not finished yet." };
const NOT_REVEALED = { code: "NotRevealed", message: "You can publish once the treasure is being revealed." };

/*
 * The engine phases in which the play engine waits on the player instead of sending. Two sponsored sends from one
 * wallet at once would both take the wallet's next user-operation nonce, so the hook sends only in these. The
 * engine may still resume this player's live hunt or claim a waiting payout first; that is its normal work.
 */
const ENGINE_IDLE: ReadonlySet<GamePhase> = new Set<GamePhase>(["ready", "finished", "paused", "digging", "needs-square"]);

function working(state: HuntActionState): boolean {
  return state.run !== null && !state.run.done && state.error === null;
}

function canRevealChain(chain: HuntChain): boolean {
  if (chain.stage === 3) return true;
  return chain.stage === 2 && chain.revealAt !== null && chain.readAt >= chain.revealAt;
}

/** viem's isAddressEqual parses both sides the same way, so letter case never decides who the player is. */
function isPlayerOf(facts: HuntFacts): boolean | null {
  return facts.wallet === null ? null : isAddressEqual(facts.wallet, facts.chain.player);
}

function newRun(kind: Run["kind"], huntId: bigint, signingIn: boolean, treasureHandle: Hex | null): Run {
  return { kind, huntId, signingIn, guest: "none", treasureHandle, opened: null, landed: false, done: false };
}

function pressReveal(state: HuntActionState, facts: HuntFacts): HuntActionState {
  const chain = facts.chain;
  if (chain.stage === 4) return state;
  const base: HuntActionState = { ...initialHuntState, last: "reveal" };
  if (chain.stage === 1) return { ...base, error: NOT_FINISHED };
  if (!canRevealChain(chain)) return { ...base, error: TOO_EARLY };
  // At stage 3 someone already asked: the handle storage holds is the one anyone may now open.
  const treasureHandle = chain.stage === 3 ? chain.handles.treasure : null;
  return { ...base, run: newRun("reveal", chain.huntId, facts.wallet === null, treasureHandle) };
}

function pressPublish(state: HuntActionState, facts: HuntFacts): HuntActionState {
  const chain = facts.chain;
  if (chain.published) return state;
  const base: HuntActionState = { ...initialHuntState, last: "publish" };
  if (isPlayerOf(facts) !== true) return { ...base, error: { code: "not-player", message: NOT_PLAYER } };
  if (chain.stage !== 3 && chain.stage !== 4) return { ...base, error: NOT_REVEALED };
  return { ...base, run: newRun("publish", chain.huntId, false, null) };
}

function retried(state: HuntActionState, facts: HuntFacts): HuntActionState {
  if (state.error === null) return state;
  const run = state.run;
  if (run !== null && !run.done) {
    return { ...state, error: null, run: run.signingIn ? { ...run, guest: "none" } : run };
  }
  if (state.last === null) return { ...state, error: null };
  const cleared: HuntActionState = { ...initialHuntState, last: state.last };
  return state.last === "reveal" ? pressReveal(cleared, facts) : pressPublish(cleared, facts);
}

function fixedError(code: string, message: string): { code: string; message: string } {
  if (code === "too-early") return TOO_EARLY;
  if (code === "not-player" || code === "NotPlayer") return { code, message: NOT_PLAYER };
  return { code, message };
}

function finished(state: HuntActionState, kind: HuntAction["kind"], change: (run: Run) => Run): HuntActionState {
  if (state.run === null || state.inFlight?.kind !== kind) return state;
  return { ...state, inFlight: null, sending: false, run: change(state.run) };
}

/** Folds one event into the state. Pure: the same state and event always give the same new state. */
export function step(state: HuntActionState, event: HuntEvent): HuntActionState {
  switch (event.type) {
    case "press":
      if (event.press === "retry") return retried(state, event.facts);
      if (working(state)) return state;
      return event.press === "reveal" ? pressReveal(state, event.facts) : pressPublish(state, event.facts);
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
      return { ...state, inFlight: null, sending: false, error: fixedError(event.code, event.message) };
  }
}

/**
 * What the hook must carry out next, or null when it waits: for a press, for the play engine, or for an action in
 * flight. Nothing here starts without a press, so a mount or a re-render never sends. A reveal pressed while
 * signed out asks for one guest only once the engine shows signed-out, the same readiness its playAsGuest needs.
 */
export function nextAction(state: HuntActionState, facts: HuntFacts): HuntAction | null {
  const run = state.run;
  if (run === null || run.done || state.error !== null || state.inFlight !== null) return null;
  if (run.landed) return { kind: "notify" };
  if (facts.wallet === null) {
    return run.signingIn && run.guest === "none" && facts.engine === "signed-out" ? { kind: "sign-in" } : null;
  }
  if (!ENGINE_IDLE.has(facts.engine)) return null;
  if (run.kind === "publish") return { kind: "publish", huntId: run.huntId };
  if (run.opened !== null) return { kind: "confirm", huntId: run.huntId, square: run.opened.square, proof: run.opened.proof };
  if (run.treasureHandle !== null) return { kind: "open", huntId: run.huntId, treasureHandle: run.treasureHandle };
  return { kind: "request", huntId: run.huntId };
}

function phaseOf(state: HuntActionState): HuntActionPhase {
  const run = state.run;
  if (state.error !== null) return "failed";
  if (run === null) return "idle";
  if (run.done) return "done";
  if (run.signingIn) return "signing-in";
  return run.kind === "reveal" ? "revealing" : "publishing";
}

function stepOf(state: HuntActionState): string | null {
  const run = state.run;
  if (run === null || !working(state)) return null;
  if (run.signingIn) return LINES.guest;
  if (run.kind === "publish") return LINES.publish;
  if (run.landed || (state.inFlight?.kind === "confirm" && state.sending)) return LINES.save;
  if (run.opened !== null) return LINES.check;
  if (run.treasureHandle !== null) return LINES.open;
  return LINES.request;
}

export function viewOf(state: HuntActionState, facts: HuntFacts): HuntActionView {
  const isPlayer = isPlayerOf(facts);
  const chain = facts.chain;
  return {
    phase: phaseOf(state),
    step: stepOf(state),
    signedIn: facts.wallet !== null,
    isPlayer,
    canReveal: canRevealChain(chain),
    canPublish: isPlayer === true && (chain.stage === 3 || chain.stage === 4) && !chain.published,
    error: state.error,
  };
}
