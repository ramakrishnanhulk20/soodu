"use client";

import { useGuestAccounts, useLogin, usePrivy, useSendTransaction } from "@privy-io/react-auth";
import type { ZamaSDK } from "@zama-fhe/sdk";
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Address, PublicClient } from "viem";
import {
  type GameSession,
  type OnState,
  GameError,
  claimPayout,
  digSquare,
  finishHunt,
  grantPermit,
  hasPermit,
  keepStopped,
  loadGame,
  openBalance,
  openClue,
  openPayout,
  outfit,
  startHunt,
} from "./actions";
import { ENTRY_FEE } from "./contracts";
import {
  type Action,
  type DigStatus,
  type GameActions,
  type GameEvent,
  type GameView,
  type Press,
  initialState,
  nextAction,
  padWaitFrom,
  step,
  viewOf,
} from "./machine";
import type { SponsoredSend } from "./send";
import { measure, timings } from "./timing";

/** The signed-in player's wallet and Zama SDK, as GameProviders hands them over once both exist. */
export type GameWiring = {
  /** True once Privy can make a guest's embedded wallet at once (GameProviders' useSignInReady). */
  signInReady: boolean;
  wallet: { player: Address; publicClient: PublicClient; walletChainId: () => string | undefined } | null;
  sdk: ZamaSDK | null;
};

export type Game = GameView & GameActions;

export const GameContext = createContext<Game | null>(null);

/** The game engine for the play screen. Must be used under GameProviders. */
export function useGame(): Game {
  const game = useContext(GameContext);
  if (game === null) throw new Error("useGame must be used inside GameProviders");
  return game;
}

const BLOCK_POLL_MS = 12_000;

const DIG_STEPS: Record<string, DigStatus> = {
  "Sealing your square": "sealing",
  Digging: "sending",
  "Waiting for the dig to settle": "settling",
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One printable line for the console only, never the page: which library error ended an action, for debugging. */
export function diagnostic(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && typeof current === "object" && depth < 6; depth++) {
    const link = current as { name?: unknown; shortMessage?: unknown; message?: unknown; cause?: unknown };
    const name = typeof link.name === "string" ? link.name : "Error";
    const text = typeof link.shortMessage === "string" ? link.shortMessage : typeof link.message === "string" ? link.message : "";
    parts.push(`${name}: ${text.split("\n")[0]}`);
    current = link.cause;
  }
  return parts.join(" <- ").replace(/[^\x20-\x7e]/g, "?").slice(0, 600);
}

/** Carries out one action the machine asked for and turns its outcome into the event that answers it. */
async function execute(action: Action, s: GameSession, progress: (status: string, dig?: DigStatus) => void): Promise<GameEvent> {
  const onState: OnState = (status) => progress(status, DIG_STEPS[status]);
  try {
    switch (action.kind) {
      case "load":
        return { type: "loaded", loaded: await loadGame(s) };
      case "permit":
        await grantPermit(s);
        return { type: "permit-granted" };
      case "outfit": {
        const done = await outfit(s, onState);
        return { type: "outfitted", block: done.block };
      }
      case "start": {
        const started = await startHunt(s, onState, { afterBlock: action.afterBlock });
        return { type: "started", huntId: started.huntId, paid: started.paid === ENTRY_FEE, block: started.block };
      }
      case "dig": {
        const dug = await digSquare(s, { huntId: action.huntId, square: action.square }, onState);
        return { type: "dug", index: dug.digIndex, square: action.square, squareHandle: dug.squareHandle, clueHandle: dug.clueHandle, hash: dug.hash, block: dug.block };
      }
      case "draw-wait": {
        const word = crypto.getRandomValues(new Uint32Array(1))[0]!;
        return { type: "wait-drawn", ms: padWaitFrom(word) };
      }
      case "wait":
        await measure("padding wait", () => sleep(action.ms));
        return { type: "waited" };
      case "finish": {
        const done = await finishHunt(s, action.huntId);
        return { type: "finished", huntId: action.huntId, deferred: done.deferred, payoutHandle: done.payoutHandle, block: done.block };
      }
      case "claim": {
        const done = await claimPayout(s, action.huntId);
        return { type: "claimed", huntId: action.huntId, alreadyPaid: done.alreadyPaid, payoutHandle: done.payoutHandle, block: done.block };
      }
      case "open": {
        const value = action.value;
        if (value.kind === "clue") return { type: "opened", value, amount: BigInt(await openClue(s, value.handle)) };
        if (value.kind === "payout") return { type: "opened", value, amount: await openPayout(s, value.handle, value.afterBlock) };
        return { type: "opened", value, amount: await openBalance(s, { afterBlock: value.afterBlock ?? undefined }) };
      }
    }
  } catch (error) {
    console.warn(`[game] ${action.kind} failed: ${diagnostic(error)}`);
    if (error instanceof GameError) return { type: "failed", action, code: error.code, message: error.message, resend: error.retry !== undefined };
    return { type: "failed", action, code: "unknown", message: "Something went wrong.", resend: false };
  }
}

/**
 * Runs the game machine against the live chain: feeds it Privy's sign-in state and the Zama SDK's readiness,
 * carries out each action nextAction names, one at a time, and turns the player's presses into events. Hosted by
 * GameProviders above the Zama provider, so the game survives the provider mounting once the wallet exists.
 */
export function useGameEngine(wiring: GameWiring): Game {
  const { ready, authenticated, user, logout } = usePrivy();
  const { createGuestAccount } = useGuestAccounts();
  const { sendTransaction } = useSendTransaction();
  const [state, dispatch] = useReducer(step, initialState);
  // A guest keeps its wallet by logging in. Privy's own modal explains every other failure; this one needs the
  // screen to say the way out, because a guest cannot be merged into an account that already exists.
  const { login } = useLogin({
    onError: (code) => {
      if (code === "linked_to_another_user") {
        dispatch({ type: "notice", code, message: "That login is already taken." });
      }
    },
  });
  const [guestPending, setGuestPending] = useState(false);
  const runningRef = useRef<Action | null>(null);
  const walletReadyRef = useRef<(() => void) | null>(null);
  const sendRef = useRef(sendTransaction);

  useEffect(() => {
    sendRef.current = sendTransaction;
  });

  const session = useMemo<GameSession | null>(() => {
    if (wiring.wallet === null || wiring.sdk === null) return null;
    const send: SponsoredSend = (input, options) => sendRef.current(input, options);
    return { ...wiring.wallet, send, sdk: wiring.sdk };
  }, [wiring.wallet, wiring.sdk]);

  const player = session?.player ?? null;
  const isGuest = user?.isGuest ?? false;
  useEffect(() => {
    if (guestPending && player !== null) setGuestPending(false);
    let status: "loading" | "signed-out" | "signing-in" | "signed-in";
    if (!ready || !wiring.signInReady) status = "loading";
    else if (guestPending) status = "signing-in";
    else if (!authenticated) status = "signed-out";
    else if (player === null) status = "loading";
    else status = "signed-in";
    dispatch({ type: "auth", status, player: status === "signed-in" ? player : null, isGuest });
  }, [ready, wiring.signInReady, authenticated, guestPending, player, isGuest]);

  useEffect(() => {
    dispatch({ type: "sdk", ready: session !== null });
  }, [session, state.player]);

  useEffect(() => {
    if (session === null || state.player === null) return;
    let cancelled = false;
    void hasPermit(session).then((has) => {
      if (!cancelled) dispatch({ type: "permit-known", has });
    });
    return () => {
      cancelled = true;
    };
  }, [session, state.player]);

  const huntLive = state.hunt !== null && state.hunt.stage === 1;
  useEffect(() => {
    if (session === null || !huntLive) return;
    const timer = setInterval(() => {
      session.publicClient
        .getBlockNumber({ cacheTime: 0 })
        .then((number) => dispatch({ type: "block", number }))
        .catch(() => undefined);
    }, BLOCK_POLL_MS);
    return () => clearInterval(timer);
  }, [session, huntLive]);

  const stoppedHunt = state.hunt !== null && state.hunt.stopped ? state.hunt.id : null;
  useEffect(() => {
    if (player !== null && stoppedHunt !== null) keepStopped(player, stoppedHunt);
  }, [player, stoppedHunt]);

  useEffect(() => {
    if (session === null || runningRef.current !== null) return;
    const action = nextAction(state);
    if (action === null) return;
    // A ref, not state: React's double effect run in development must not start the same action twice.
    runningRef.current = action;
    dispatch({ type: "begin", action });
    void execute(action, session, (status, dig) => dispatch({ type: "progress", status, dig })).then((event) => {
      runningRef.current = null;
      dispatch(event);
    });
  }, [state, session]);

  const press = (p: Press) => dispatch({ type: "press", press: p });

  useEffect(() => {
    if (player !== null) walletReadyRef.current?.();
  }, [player]);

  const playAsGuest = useCallback(() => {
    if (!ready || !wiring.signInReady || authenticated || guestPending) return;
    setGuestPending(true);
    void measure("guest wallet and Zama SDK ready", () => new Promise<void>((resolve) => (walletReadyRef.current = resolve)));
    measure("guest account", () => createGuestAccount()).catch((error: unknown) => {
      console.warn(`[game] guest sign-in failed: ${diagnostic(error)}`);
      dispatch({ type: "notice", code: "guest-failed", message: "Signing in as a guest did not work. Try again." });
      setGuestPending(false);
    });
  }, [ready, wiring.signInReady, authenticated, guestPending, createGuestAccount]);

  const signOut = useCallback(() => {
    const sdk = wiring.sdk;
    void (async () => {
      await sdk?.permits.clear().catch(() => undefined);
      await logout();
    })();
  }, [wiring.sdk, logout]);

  const view = viewOf(state, timings());
  return {
    ...view,
    playAsGuest,
    signIn: () => login(),
    signOut,
    showPrivate: () => press({ kind: "show-private" }),
    getTestMoney: () => press({ kind: "get-test-money" }),
    start: () => press({ kind: "start" }),
    dig: (square: number) => press({ kind: "dig", square }),
    stop: () => press({ kind: "stop" }),
    retry: () => press({ kind: "retry" }),
    newHunt: () => press({ kind: "new-hunt" }),
  };
}
