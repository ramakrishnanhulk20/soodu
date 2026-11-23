import type { Address, Hex } from "viem";

/*
 * The game's rules as a pure reducer: no React, no network, no clock and no randomness. `step` folds an event
 * into the state, `nextAction` says what the engine must do next, and `viewOf` is what a screen shows. Every
 * rule of ARCHITECTURE d1, d4 to d8 and g1 to g6 lives here; actions.ts only carries out what this decides.
 */

export const SHOVELS = 6;
export const HIT_CLUE = 5;
export const UNPAID_CLUE = 7;
export const OUTFIT_EVERY_STARTS = 20;
/** A dig lands in a later block than the one just read, so with fewer than 2 blocks left the hunt finishes. */
export const DIG_MARGIN_BLOCKS = 2n;
export const PAD_WAIT_MIN_MS = 4_000;
export const PAD_WAIT_MAX_MS = 12_000;
/** Two failed finish sends in a row, the automatic resend included, and the engine waits for the player. */
const FINISH_TRIES = 2;

export type GamePhase =
  | "loading"
  | "signed-out"
  | "signing-in"
  | "ready"
  | "starting"
  | "digging"
  | "busy"
  | "padding"
  | "needs-square"
  | "finishing"
  | "finished"
  | "paused";

export type DigStatus = "sealing" | "sending" | "settling" | "opening" | "done" | "sealed";
/** squareHandle, clueHandle and txHash are what the chain holds for the dig: the play screen's chain view. */
export type DigView = {
  index: number;
  square: number | null;
  clue: number | null;
  status: DigStatus;
  squareHandle: Hex | null;
  clueHandle: Hex | null;
  txHash: Hex | null;
};
export type Timing = { label: string; ms: number; at: number };

export type GameView = {
  phase: GamePhase;
  status: string | null;
  error: { code: string; message: string } | null;
  player: Address | null;
  isGuest: boolean;
  hasPermit: boolean;
  balance: bigint | null;
  hunt: {
    id: bigint;
    paid: boolean | null;
    digs: DigView[];
    deadlineBlock: bigint;
    blocksLeft: number;
    canStop: boolean;
    hitIndex: number | null;
    /** Shovels used so far, 0 to 6. */
    shovel: number;
  } | null;
  result: { huntId: bigint; paid: boolean; prize: bigint; payout: bigint | null } | null;
  pendingClaims: bigint[];
  timings: Timing[];
};

export type GameActions = {
  playAsGuest(): void;
  signIn(): void;
  signOut(): void;
  showPrivate(): void;
  getTestMoney(): void;
  start(): void;
  dig(square: number): void;
  stop(): void;
  retry(): void;
  newHunt(): void;
};

export type ValueToOpen =
  | { kind: "balance"; afterBlock: bigint | null }
  | { kind: "clue"; index: number; handle: Hex }
  | { kind: "payout"; handle: Hex; afterBlock: bigint };

export type Action =
  | { kind: "load" }
  | { kind: "permit" }
  | { kind: "outfit"; byRule: boolean }
  | { kind: "start"; afterBlock: bigint | null }
  | { kind: "dig"; huntId: bigint; square: number; padding: boolean; shovel: number }
  | { kind: "draw-wait" }
  | { kind: "wait"; ms: number }
  | { kind: "finish"; huntId: bigint; resend: boolean }
  | { kind: "claim"; huntId: bigint }
  | { kind: "open"; value: ValueToOpen };

/** A live hunt as the chain and this device know it after a reload (d4). */
export type LoadedHunt = {
  id: bigint;
  stage: number;
  startBlock: bigint;
  deadlineBlock: bigint;
  /** The landed digs in order; `square` is null when this device kept no square for that dig. */
  digs: { square: number | null; squareHandle: Hex; clueHandle: Hex }[];
  /** The player pressed Stop on this device before the reload. */
  stopped: boolean;
};

export type Loaded = {
  paused: boolean;
  startCount: number;
  /**
   * The chain holds an Outfitted log for this player at or after the block of their latest HuntStarted (for a
   * count of 0, any Outfitted log at all). Read only when the start count is a multiple of 20.
   */
  outfittedSinceLastStart: boolean;
  prizes: readonly bigint[];
  digWindow: bigint;
  latestBlock: bigint;
  pendingClaims: bigint[];
  hunt: LoadedHunt | null;
};

export type Press =
  | { kind: "show-private" }
  | { kind: "get-test-money" }
  | { kind: "start" }
  | { kind: "dig"; square: number }
  | { kind: "stop" }
  | { kind: "retry" }
  | { kind: "new-hunt" };

export type GameEvent =
  | { type: "auth"; status: "loading" | "signed-out" | "signing-in" | "signed-in"; player: Address | null; isGuest: boolean }
  | { type: "sdk"; ready: boolean }
  | { type: "permit-known"; has: boolean }
  | { type: "block"; number: bigint }
  | { type: "press"; press: Press }
  | { type: "progress"; status: string; dig?: DigStatus }
  | { type: "begin"; action: Action }
  | { type: "loaded"; loaded: Loaded }
  | { type: "permit-granted" }
  | { type: "outfitted"; block: bigint }
  | { type: "started"; huntId: bigint; paid: boolean; block: bigint }
  | { type: "dug"; index: number; square: number; squareHandle: Hex; clueHandle: Hex; hash: Hex; block: bigint }
  | { type: "wait-drawn"; ms: number }
  | { type: "waited" }
  | { type: "finished"; huntId: bigint; deferred: boolean; payoutHandle: Hex | null; block: bigint }
  | { type: "claimed"; huntId: bigint; alreadyPaid: boolean; payoutHandle: Hex | null; block: bigint | null }
  | { type: "opened"; value: ValueToOpen; amount: bigint }
  | { type: "failed"; action: Action; code: string; message: string; resend: boolean }
  /** A failure outside the engine's own actions, such as a sign-in, shown with its fixed message. */
  | { type: "notice"; code: string; message: string };

type Dig = {
  index: number;
  square: number | null;
  squareHandle: Hex | null;
  clueHandle: Hex | null;
  /** Null for a dig read back from the chain on resume, which keeps no hash. */
  txHash: Hex | null;
  clue: number | null;
  status: DigStatus;
};

type Hunt = {
  id: bigint;
  paid: boolean | null;
  stage: number;
  startBlock: bigint;
  deadlineBlock: bigint;
  digs: Dig[];
  /** The dig being sealed, sent or settled; it joins `digs` once its Dug event is seen. */
  pending: Dig | null;
  /** A square the player pressed, waiting for the engine to dig it. */
  wantDig: number | null;
  stopped: boolean;
  windowClosed: boolean;
  padWaitMs: number | null;
  padWaited: boolean;
  finishFailures: number;
};

type Result = {
  huntId: bigint;
  paid: boolean;
  prize: bigint;
  deferred: boolean;
  payoutHandle: Hex | null;
  payoutBlock: bigint | null;
  payout: bigint | null;
};

export type GameState = {
  auth: "loading" | "signed-out" | "signing-in" | "signed-in";
  player: Address | null;
  isGuest: boolean;
  sdkReady: boolean;
  hasPermit: boolean;
  loaded: boolean;
  paused: boolean;
  startCount: number | null;
  /**
   * An outfit landed after the player's latest start, as the chain shows it. The d1 rule reads only this and the
   * start count, both public, so a reload between the rule's outfit and the start never sends a second one.
   */
  outfittedSinceLastStart: boolean;
  prizes: readonly bigint[] | null;
  digWindow: bigint | null;
  latestBlock: bigint | null;
  balance: bigint | null;
  /** The balance moved since it was last opened, so the old value is no longer shown. */
  balanceStale: boolean;
  /** The block of the last transaction that moved cUSDT, read at or after to skip a lagging node. */
  lastMoveBlock: bigint | null;
  wantPrivate: boolean;
  /** The permit or the balance open failed, so the player's retry() asks for the balance again. */
  retryPrivate: boolean;
  wantStart: boolean;
  wantOutfit: boolean;
  hunt: Hunt | null;
  result: Result | null;
  pendingClaims: bigint[];
  claimsTried: bigint[];
  inFlight: Action | null;
  /** An action that failed in a way only the player's retry() may restart. */
  stuck: Action | null;
  status: string | null;
  error: { code: string; message: string } | null;
};

export const initialState: GameState = {
  auth: "loading",
  player: null,
  isGuest: false,
  sdkReady: false,
  hasPermit: false,
  loaded: false,
  paused: false,
  startCount: null,
  outfittedSinceLastStart: false,
  prizes: null,
  digWindow: null,
  latestBlock: null,
  balance: null,
  balanceStale: true,
  lastMoveBlock: null,
  wantPrivate: false,
  retryPrivate: false,
  wantStart: false,
  wantOutfit: false,
  hunt: null,
  result: null,
  pendingClaims: [],
  claimsTried: [],
  inFlight: null,
  stuck: null,
  status: null,
  error: null,
};

/** Everything that belongs to one player, dropped when the account changes or signs out (threat model C8.6). */
function forPlayer(player: Address | null, isGuest: boolean, auth: GameState["auth"]): GameState {
  return { ...initialState, auth, player, isGuest };
}

function live(hunt: Hunt | null): hunt is Hunt {
  return hunt !== null && hunt.stage === 1;
}

function hitIndexOf(hunt: Hunt): number | null {
  const hit = hunt.digs.find((dig) => dig.clue === HIT_CLUE);
  return hit === undefined ? null : hit.index;
}

function allOpened(hunt: Hunt): boolean {
  return hunt.digs.every((dig) => dig.clue !== null);
}

function windowOpen(state: GameState, hunt: Hunt): boolean {
  if (hunt.windowClosed || state.latestBlock === null) return false;
  return state.latestBlock + DIG_MARGIN_BLOCKS <= hunt.deadlineBlock;
}

/**
 * The square padding repeats (d6): the hit square after a hit, otherwise the square of the last dig. When the hit
 * square is not known on this device but a later dig's is, that one serves: after a hit no dig changes the
 * winnings. Null means this device does not know a square to repeat.
 */
function padSquare(hunt: Hunt): number | null {
  const hit = hitIndexOf(hunt);
  if (hit !== null) {
    const hitSquare = hunt.digs[hit]?.square ?? null;
    if (hitSquare !== null) return hitSquare;
  } else if (!hunt.stopped) {
    return null;
  }
  return hunt.digs.at(-1)?.square ?? null;
}

function paddingDue(state: GameState, hunt: Hunt): boolean {
  return (
    live(hunt) &&
    hunt.pending === null &&
    hunt.digs.length < SHOVELS &&
    allOpened(hunt) &&
    (hitIndexOf(hunt) !== null || hunt.stopped) &&
    windowOpen(state, hunt)
  );
}

function finishDue(state: GameState, hunt: Hunt): boolean {
  return (
    live(hunt) &&
    hunt.pending === null &&
    hunt.wantDig === null &&
    hunt.finishFailures < FINISH_TRIES &&
    allOpened(hunt) &&
    (hunt.digs.length === SHOVELS || !windowOpen(state, hunt))
  );
}

function canStop(state: GameState, hunt: Hunt): boolean {
  return (
    live(hunt) &&
    state.inFlight === null &&
    hunt.pending === null &&
    !hunt.stopped &&
    hunt.digs.length >= 1 &&
    hunt.digs.length < SHOVELS &&
    allOpened(hunt) &&
    hitIndexOf(hunt) === null &&
    windowOpen(state, hunt)
  );
}

function canDig(state: GameState, hunt: Hunt): boolean {
  if (!live(hunt) || state.inFlight !== null || state.stuck !== null) return false;
  if (hunt.pending !== null || hunt.wantDig !== null || hunt.digs.length >= SHOVELS) return false;
  if (!allOpened(hunt) || !windowOpen(state, hunt)) return false;
  // Once padding owns the remaining shovels the player digs only when this device lacks a square to repeat.
  const padding = hitIndexOf(hunt) !== null || hunt.stopped;
  return !padding || padSquare(hunt) === null;
}

function inferPaid(hunt: Hunt): boolean | null {
  if (hunt.paid !== null) return hunt.paid;
  const opened = hunt.digs.find((dig) => dig.clue !== null);
  return opened === undefined ? null : opened.clue !== UNPAID_CLUE;
}

function prizeOf(state: GameState, hunt: Hunt, paid: boolean): bigint {
  const hit = hitIndexOf(hunt);
  if (!paid || hit === null || state.prizes === null) return 0n;
  return state.prizes[hit] ?? 0n;
}

export function formatCusdt(amount: bigint): string {
  const whole = amount / 1_000_000n;
  const fraction = (amount % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}

function resultLine(result: Result): string {
  if (!result.paid) return "This hunt was not paid, so it could not win";
  if (result.prize > 0n) return `You found it: ${formatCusdt(result.prize)} cUSDT is in your wallet`;
  return "No treasure this time";
}

function updateHunt(state: GameState, change: (hunt: Hunt) => Hunt): GameState {
  return state.hunt === null ? state : { ...state, hunt: change(state.hunt) };
}

function statusFor(state: GameState, action: Action): string {
  switch (action.kind) {
    case "load":
      return "Reading your game";
    case "permit":
      return "Signing your permit";
    case "outfit":
      return "Minting 100 test cUSDT";
    case "start":
      return "Sealing your entry fee";
    case "dig":
      return action.padding ? `Sealing your hunt: shovel ${action.shovel} of ${SHOVELS}` : "Sealing your square";
    case "draw-wait":
    case "wait":
      return `Sealing your hunt: shovel ${(state.hunt?.digs.length ?? 0) + 1} of ${SHOVELS}`;
    case "finish":
      return action.resend ? "Closing the hunt needs another try. Sending it again." : "Closing your hunt";
    case "claim":
      return "Claiming your payout";
    case "open":
      return action.value.kind === "clue" ? "Reading your clue" : action.value.kind === "balance" ? "Opening your balance" : "Opening your payout";
  }
}

function newHunt(huntId: bigint, paid: boolean | null, startBlock: bigint, deadlineBlock: bigint): Hunt {
  return {
    id: huntId,
    paid,
    stage: 1,
    startBlock,
    deadlineBlock,
    digs: [],
    pending: null,
    wantDig: null,
    stopped: false,
    windowClosed: false,
    padWaitMs: null,
    padWaited: false,
    finishFailures: 0,
  };
}

function onPress(state: GameState, press: Press): GameState {
  if (state.auth !== "signed-in") return state;
  const hunt = state.hunt;
  switch (press.kind) {
    case "show-private":
      return { ...state, wantPrivate: true, retryPrivate: false, balanceStale: true, error: null };
    case "get-test-money":
      return { ...state, wantOutfit: true, error: null };
    case "start":
      if (live(hunt) || state.paused || state.wantStart) return state;
      return { ...state, wantStart: true, hunt: null, result: null, error: null };
    case "dig":
      if (!Number.isInteger(press.square) || press.square < 0 || press.square > 255) return state;
      if (hunt === null || !canDig(state, hunt)) return state;
      return { ...state, hunt: { ...hunt, wantDig: press.square }, error: null };
    case "stop":
      if (hunt === null || !canStop(state, hunt)) return state;
      return { ...state, hunt: { ...hunt, stopped: true }, error: null };
    case "retry": {
      if (state.stuck === null) {
        return state.retryPrivate
          ? { ...state, retryPrivate: false, wantPrivate: true, balanceStale: true, error: null }
          : { ...state, error: null };
      }
      const stuck = state.stuck;
      let next: GameState = { ...state, stuck: null, error: null };
      if (stuck.kind === "load") next = { ...next, loaded: false };
      if (stuck.kind === "finish") next = updateHunt(next, (h) => ({ ...h, finishFailures: 0 }));
      if (stuck.kind === "open" && stuck.value.kind === "clue") {
        const index = stuck.value.index;
        next = updateHunt(next, (h) => ({ ...h, digs: h.digs.map((d) => (d.index === index ? { ...d, status: "opening" } : d)) }));
      }
      return next;
    }
    case "new-hunt":
      if (live(hunt) || state.result === null) return state;
      return { ...state, hunt: null, result: null, status: null, error: null };
  }
}

function onFailed(state: GameState, event: Extract<GameEvent, { type: "failed" }>): GameState {
  const error = { code: event.code, message: event.message };
  const base: GameState = { ...state, inFlight: null, error, status: null };
  const action = event.action;
  switch (action.kind) {
    case "load":
      return { ...base, stuck: action };
    case "permit":
      return { ...base, wantPrivate: false, retryPrivate: true };
    case "outfit":
      return action.byRule ? { ...base, wantStart: false } : { ...base, wantOutfit: false };
    case "start":
      if (event.code === "EnforcedPause") return { ...base, wantStart: false, paused: true };
      if (event.code === "HuntAlreadyLive") return { ...base, wantStart: false, loaded: false };
      return { ...base, wantStart: false };
    case "dig": {
      const withoutPending = updateHunt(base, (h) => ({ ...h, pending: null, wantDig: null, padWaitMs: null, padWaited: false }));
      if (event.code === "DigWindowClosed" || event.code === "NoShovelsLeft") {
        return updateHunt({ ...withoutPending, error: null }, (h) => ({ ...h, windowClosed: true }));
      }
      if (event.code === "NotLive") return { ...withoutPending, loaded: false };
      return action.padding ? { ...withoutPending, stuck: action } : withoutPending;
    }
    case "draw-wait":
    case "wait":
      return updateHunt({ ...base, stuck: action }, (h) => ({ ...h, padWaitMs: null, padWaited: false }));
    case "finish": {
      if (event.code === "NotLive") return { ...base, loaded: false, error: null };
      const failures = (state.hunt?.finishFailures ?? 0) + 1;
      const withCount = updateHunt(base, (h) => ({ ...h, finishFailures: failures }));
      if (event.resend && failures < FINISH_TRIES) {
        return { ...withCount, error: null, status: "Closing the hunt needs another try. Sending it again." };
      }
      return {
        ...withCount,
        stuck: action,
        error: event.resend ? { code: event.code, message: "Closing your hunt did not go through. Try again in a minute." } : error,
      };
    }
    case "claim":
      return { ...base, claimsTried: [...state.claimsTried, action.huntId] };
    case "open": {
      if (action.value.kind === "clue") {
        const index = action.value.index;
        return updateHunt({ ...base, stuck: action }, (h) => ({
          ...h,
          digs: h.digs.map((d) => (d.index === index ? { ...d, status: "sealed" } : d)),
        }));
      }
      if (action.value.kind === "balance") return { ...base, wantPrivate: false, retryPrivate: true, balanceStale: false, balance: null };
      return { ...base, stuck: action };
    }
  }
}

function onOpened(state: GameState, event: Extract<GameEvent, { type: "opened" }>): GameState {
  const base: GameState = { ...state, inFlight: null, status: null };
  const value = event.value;
  if (value.kind === "balance") {
    const status = base.result !== null && base.hunt !== null && !live(base.hunt) ? resultLine(base.result) : `${formatCusdt(event.amount)} cUSDT`;
    return { ...base, balance: event.amount, balanceStale: false, wantPrivate: false, status };
  }
  if (value.kind === "payout") {
    if (base.result === null) return base;
    const result = { ...base.result, payout: event.amount };
    return { ...base, result, balanceStale: true, status: resultLine(result) };
  }
  const clue = Number(event.amount);
  return updateHunt(base, (h) => {
    const digs = h.digs.map((d) => (d.index === value.index ? { ...d, clue, status: "done" as const } : d));
    const updated = { ...h, digs };
    return { ...updated, paid: inferPaid(updated) };
  });
}

/** Folds one event into the state. Pure: the same state and event always give the same new state. */
export function step(state: GameState, event: GameEvent): GameState {
  switch (event.type) {
    case "auth": {
      if (event.status !== "signed-in") {
        // A failed sign-in lands back on signed-out; its message stays so the player sees why.
        const keep = state.auth === "signing-in" && event.status === "signed-out" ? state.error : null;
        return { ...forPlayer(null, false, event.status), error: keep };
      }
      if (state.player !== event.player) return forPlayer(event.player, event.isGuest, "signed-in");
      return { ...state, auth: "signed-in", isGuest: event.isGuest };
    }
    case "sdk":
      return { ...state, sdkReady: event.ready };
    case "permit-known":
      return { ...state, hasPermit: event.has };
    case "block":
      return state.latestBlock !== null && event.number <= state.latestBlock ? state : { ...state, latestBlock: event.number };
    case "press":
      return onPress(state, event.press);
    case "progress": {
      const action = state.inFlight;
      const keepLine = action?.kind === "dig" && action.padding;
      const next = keepLine ? state : { ...state, status: event.status };
      const digStatus = event.dig;
      if (digStatus === undefined) return next;
      return updateHunt(next, (h) => (h.pending === null ? h : { ...h, pending: { ...h.pending, status: digStatus } }));
    }
    case "begin": {
      const action = event.action;
      let next: GameState = { ...state, inFlight: action, error: null, status: statusFor(state, action) };
      if (action.kind === "dig") {
        next = updateHunt(next, (h) => ({
          ...h,
          wantDig: null,
          pending: { index: h.digs.length, square: action.square, squareHandle: null, clueHandle: null, txHash: null, clue: null, status: "sealing" },
        }));
      }
      return next;
    }
    case "loaded": {
      const loaded = event.loaded;
      const resumed = loaded.hunt;
      let hunt: Hunt | null = state.hunt !== null && !live(state.hunt) && resumed === null ? state.hunt : null;
      if (resumed !== null && resumed.stage === 1) {
        hunt = {
          ...newHunt(resumed.id, null, resumed.startBlock, resumed.deadlineBlock),
          stopped: resumed.stopped,
          digs: resumed.digs.map((d, index) => ({
            index,
            square: d.square,
            squareHandle: d.squareHandle,
            clueHandle: d.clueHandle,
            txHash: null,
            clue: null,
            status: "opening" as const,
          })),
        };
      }
      return {
        ...state,
        inFlight: null,
        loaded: true,
        paused: loaded.paused,
        startCount: loaded.startCount,
        outfittedSinceLastStart: loaded.outfittedSinceLastStart,
        prizes: loaded.prizes,
        digWindow: loaded.digWindow,
        latestBlock: state.latestBlock !== null && state.latestBlock > loaded.latestBlock ? state.latestBlock : loaded.latestBlock,
        pendingClaims: loaded.pendingClaims,
        hunt,
        result: hunt === null || !live(hunt) ? state.result : null,
        status: null,
      };
    }
    case "permit-granted":
      return { ...state, inFlight: null, hasPermit: true, status: null };
    case "outfitted": {
      const action = state.inFlight;
      const byRule = action?.kind === "outfit" && action.byRule;
      return {
        ...state,
        inFlight: null,
        wantOutfit: byRule ? state.wantOutfit : false,
        // Any outfit counts, the player's own press included, exactly as the Outfitted log will on chain.
        outfittedSinceLastStart: true,
        balance: null,
        balanceStale: true,
        lastMoveBlock: event.block,
        status: "100 test cUSDT added",
      };
    }
    case "started": {
      const startBlock = event.block;
      const deadlineBlock = startBlock + (state.digWindow ?? 0n);
      return {
        ...state,
        inFlight: null,
        wantStart: false,
        hasPermit: true,
        startCount: (state.startCount ?? 0) + 1,
        outfittedSinceLastStart: false,
        hunt: newHunt(event.huntId, event.paid, startBlock, deadlineBlock),
        result: null,
        balance: null,
        balanceStale: true,
        lastMoveBlock: event.block,
        latestBlock: state.latestBlock !== null && state.latestBlock > event.block ? state.latestBlock : event.block,
        status: `Hunt ${event.huntId} started`,
      };
    }
    case "dug": {
      const base = { ...state, inFlight: null, status: null };
      const latestBlock = base.latestBlock !== null && base.latestBlock > event.block ? base.latestBlock : event.block;
      return updateHunt({ ...base, latestBlock }, (h) => ({
        ...h,
        pending: null,
        padWaitMs: null,
        padWaited: false,
        digs: [
          ...h.digs.filter((d) => d.index !== event.index),
          { index: event.index, square: event.square, squareHandle: event.squareHandle, clueHandle: event.clueHandle, txHash: event.hash, clue: null, status: "opening" as const },
        ].sort((a, b) => a.index - b.index),
      }));
    }
    case "wait-drawn":
      return updateHunt({ ...state, inFlight: null }, (h) => ({ ...h, padWaitMs: event.ms, padWaited: false }));
    case "waited":
      return updateHunt({ ...state, inFlight: null }, (h) => ({ ...h, padWaited: true }));
    case "finished": {
      const hunt = state.hunt;
      if (hunt === null || hunt.id !== event.huntId) return { ...state, inFlight: null };
      const paid = inferPaid(hunt) ?? false;
      const result: Result = {
        huntId: hunt.id,
        paid,
        prize: prizeOf(state, hunt, paid),
        deferred: event.deferred,
        payoutHandle: event.deferred ? null : event.payoutHandle,
        payoutBlock: event.deferred ? null : event.block,
        payout: null,
      };
      return {
        ...state,
        inFlight: null,
        hunt: { ...hunt, stage: 2, paid },
        result,
        pendingClaims: event.deferred && !state.pendingClaims.includes(hunt.id) ? [...state.pendingClaims, hunt.id] : state.pendingClaims,
        balance: null,
        balanceStale: true,
        lastMoveBlock: event.block,
        status: resultLine(result),
      };
    }
    case "claimed": {
      const pendingClaims = state.pendingClaims.filter((id) => id !== event.huntId);
      const claimsTried = [...state.claimsTried, event.huntId];
      let result = state.result;
      if (result !== null && result.huntId === event.huntId && !event.alreadyPaid && event.payoutHandle !== null && event.block !== null) {
        result = { ...result, deferred: false, payoutHandle: event.payoutHandle, payoutBlock: event.block };
      }
      return {
        ...state,
        inFlight: null,
        pendingClaims,
        claimsTried,
        result,
        balanceStale: true,
        lastMoveBlock: event.block ?? state.lastMoveBlock,
        status: null,
      };
    }
    case "opened":
      return onOpened(state, event);
    case "failed":
      return onFailed(state, event);
    case "notice":
      return { ...state, error: { code: event.code, message: event.message } };
  }
}

/**
 * What the engine must do next, or null when it waits for the player or for an action in flight. The order is
 * the order of the rules: read the game, then the hunt (open each landed clue before anything else, then
 * finish, then the player's dig, then padding), then the result, then waiting payouts, then the player's own
 * presses for test money and a start.
 */
export function nextAction(state: GameState): Action | null {
  if (state.inFlight !== null || state.stuck !== null) return null;
  if (state.auth !== "signed-in" || !state.sdkReady) return null;
  if (!state.loaded) return { kind: "load" };
  if (state.wantPrivate && !state.hasPermit) return { kind: "permit" };

  const hunt = state.hunt;
  if (live(hunt)) {
    if (hunt.pending !== null) return null;
    const unopened = hunt.digs.find((dig) => dig.clue === null && dig.status === "opening" && dig.clueHandle !== null);
    if (unopened !== undefined) {
      return state.hasPermit && unopened.clueHandle !== null
        ? { kind: "open", value: { kind: "clue", index: unopened.index, handle: unopened.clueHandle } }
        : null;
    }
    if (finishDue(state, hunt)) return { kind: "finish", huntId: hunt.id, resend: hunt.finishFailures > 0 };
    if (hunt.wantDig !== null) {
      return { kind: "dig", huntId: hunt.id, square: hunt.wantDig, padding: false, shovel: hunt.digs.length + 1 };
    }
    if (paddingDue(state, hunt)) {
      const square = padSquare(hunt);
      if (square === null) return null;
      if (hunt.padWaitMs === null) return { kind: "draw-wait" };
      if (!hunt.padWaited) return { kind: "wait", ms: hunt.padWaitMs };
      return { kind: "dig", huntId: hunt.id, square, padding: true, shovel: hunt.digs.length + 1 };
    }
    // The player's turn: an asked-for balance may open, since a decryption puts nothing on chain.
    if (state.wantPrivate && state.hasPermit) return { kind: "open", value: { kind: "balance", afterBlock: state.lastMoveBlock } };
    return null;
  }

  const result = state.result;
  if (result !== null && state.hasPermit && result.payout === null && result.payoutHandle !== null && result.payoutBlock !== null) {
    return { kind: "open", value: { kind: "payout", handle: result.payoutHandle, afterBlock: result.payoutBlock } };
  }

  // Every waiting payout is claimed, won or lost (g6), and only between hunts, never among a hunt's digs.
  const claim = state.pendingClaims.find((id) => !state.claimsTried.includes(id));
  if (claim !== undefined) return { kind: "claim", huntId: claim };

  if (result !== null && state.hasPermit && state.balanceStale && (result.payout !== null || result.deferred)) {
    return { kind: "open", value: { kind: "balance", afterBlock: state.lastMoveBlock } };
  }
  if (state.wantPrivate && state.hasPermit) return { kind: "open", value: { kind: "balance", afterBlock: state.lastMoveBlock } };

  if (state.wantOutfit) return { kind: "outfit", byRule: false };
  if (state.wantStart && !state.paused && state.startCount !== null) {
    if (state.startCount % OUTFIT_EVERY_STARTS === 0 && !state.outfittedSinceLastStart) return { kind: "outfit", byRule: true };
    return { kind: "start", afterBlock: state.lastMoveBlock };
  }
  return null;
}

export function phaseOf(state: GameState): GamePhase {
  if (state.auth === "loading") return "loading";
  if (state.auth === "signed-out") return "signed-out";
  if (state.auth === "signing-in") return "signing-in";
  if (!state.sdkReady || !state.loaded) return "loading";
  const action = state.inFlight;
  const hunt = state.hunt;
  if (live(hunt)) {
    if (action?.kind === "finish" || finishDue(state, hunt) || hunt.finishFailures >= FINISH_TRIES) return "finishing";
    // After a hit or a stop the player has no dig left to make, so a padding dig's clue opening is padding too.
    if (hitIndexOf(hunt) !== null || hunt.stopped) {
      return action === null && paddingDue(state, hunt) && padSquare(hunt) === null ? "needs-square" : "padding";
    }
    if (action !== null || hunt.pending !== null) return "busy";
    return "digging";
  }
  if (state.wantStart || action?.kind === "start" || (action?.kind === "outfit" && action.byRule)) return "starting";
  if (state.result !== null) return "finished";
  if (state.paused) return "paused";
  if (action !== null) return "busy";
  return "ready";
}

function digView(dig: Dig): DigView {
  return { index: dig.index, square: dig.square, clue: dig.clue, status: dig.status, squareHandle: dig.squareHandle, clueHandle: dig.clueHandle, txHash: dig.txHash };
}

export function viewOf(state: GameState, timings: Timing[] = []): GameView {
  const hunt = state.hunt;
  let huntView: GameView["hunt"] = null;
  if (hunt !== null) {
    const digs = [...hunt.digs, ...(hunt.pending === null ? [] : [hunt.pending])].map(digView);
    const left = state.latestBlock === null ? 0n : hunt.deadlineBlock - state.latestBlock;
    huntView = {
      id: hunt.id,
      paid: inferPaid(hunt),
      digs,
      deadlineBlock: hunt.deadlineBlock,
      blocksLeft: left > 0n ? Number(left) : 0,
      canStop: canStop(state, hunt),
      hitIndex: hitIndexOf(hunt),
      shovel: hunt.digs.length,
    };
  }
  const result = state.result === null ? null : { huntId: state.result.huntId, paid: state.result.paid, prize: state.result.prize, payout: state.result.payout };
  return {
    phase: phaseOf(state),
    status: state.status,
    error: state.error,
    player: state.player,
    isGuest: state.isGuest,
    hasPermit: state.hasPermit,
    balance: state.balanceStale ? null : state.balance,
    hunt: huntView,
    result,
    pendingClaims: state.pendingClaims,
    timings,
  };
}

/**
 * g6 from events alone: the hunts whose finish deferred the payout and that have no PayoutClaimed since, in finish
 * order, each once.
 */
export function waitingPayouts(finished: readonly { huntId: bigint; deferred: boolean }[], claimed: readonly bigint[]): bigint[] {
  const done = new Set(claimed);
  const waiting: bigint[] = [];
  for (const finish of finished) {
    if (finish.deferred && !done.has(finish.huntId) && !waiting.includes(finish.huntId)) waiting.push(finish.huntId);
  }
  return waiting;
}

/** The wait before a padding dig, from one random 32-bit word, inside 4 to 12 seconds. */
export function padWaitFrom(word: number): number {
  return PAD_WAIT_MIN_MS + (word % (PAD_WAIT_MAX_MS - PAD_WAIT_MIN_MS + 1));
}
