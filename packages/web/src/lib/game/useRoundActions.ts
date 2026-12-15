"use client";

import { useSendTransaction } from "@privy-io/react-auth";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useGameWallet } from "@/components/providers/GameProviders";
import { type GameSession, GameError } from "./actions";
import type { RoundChain } from "./island";
import { confirmRoundReveal, openRoundTreasure, publishBook, requestRoundReveal } from "./islandActions";
import {
  type RoundAction,
  type RoundActionState,
  type RoundActionView,
  type RoundActions,
  type RoundBook,
  type RoundEvent,
  type RoundFacts,
  type RoundPress,
  initialRoundState,
  nextAction,
  step,
  viewOf,
} from "./roundActions";
import type { SponsoredSend } from "./send";
import { diagnostic, useGame } from "./useGame";
import { sessionFor } from "./useHuntActions";
import { useIslandSending } from "./useIsland";

export type { RoundActionPhase, RoundActionView, RoundActions, RoundBook } from "./roundActions";

type Store = { state: RoundActionState; listeners: Set<() => void> };

/*
 * The state lives outside React, one store per round, for the reason useHuntActions gives: the page remounts when
 * the guest wallet arrives, and a reveal pressed while signed out has to carry on instead of starting over.
 */
const stores = new Map<string, Store>();

function storeOf(roundId: bigint): Store {
  const fresh: Store = { state: initialRoundState, listeners: new Set() };
  // A server render keeps nothing: the store is only ever written by presses and effects in the browser.
  if (typeof window === "undefined") return fresh;
  const key = roundId.toString();
  const kept = stores.get(key);
  if (kept !== undefined) return kept;
  stores.set(key, fresh);
  return fresh;
}

function dispatch(store: Store, event: RoundEvent): void {
  const next = step(store.state, event);
  if (next === store.state) return;
  store.state = next;
  for (const listener of store.listeners) listener();
}

type Sending = Extract<RoundAction, { kind: "request" | "open" | "confirm" | "publish" }>;

/** Carries out one action with the island's own function and turns its outcome into the event that answers it. */
async function carryOut(action: Sending, s: GameSession): Promise<RoundEvent> {
  try {
    switch (action.kind) {
      case "request":
        return { type: "requested", treasureHandle: (await requestRoundReveal(s, action.roundId)).treasureHandle };
      case "open": {
        const opened = await openRoundTreasure(s, action.treasureHandle);
        return { type: "opened", square: opened.square, proof: opened.proof, verified: opened.verified };
      }
      case "confirm":
        await confirmRoundReveal(s, action.roundId, action.square, action.proof);
        return { type: "confirmed" };
      case "publish":
        await publishBook(s, action.bookId);
        return { type: "published" };
    }
  } catch (error) {
    console.warn(`[round] ${action.kind} failed: ${diagnostic(error)}`);
    if (error instanceof GameError) return { type: "failed", action, code: error.code, message: error.message };
    return { type: "failed", action, code: "unknown", message: "Something went wrong." };
  }
}

/**
 * The reveal and publish actions behind a finished island round's page (ARCHITECTURE j8). Must be used under
 * GameProviders. Nothing is sent on mount or on a re-render: only reveal() and publish(bookId) start anything, and
 * retry() repeats the last failed action. A reveal pressed while signed out first makes a guest with the play
 * engine's own playAsGuest. Sends wait while the play engine or the island engine is sending from the same wallet;
 * a screen that shows the island's own buttons beside these must not offer them while `phase` is working, since
 * the island engine does not wait for this hook. `onChanged` is called once after a confirm or a publish lands, so
 * the screen checks the round again.
 */
export function useRoundActions(chain: RoundChain, books: readonly RoundBook[], onChanged: () => void): RoundActionView & RoundActions {
  const game = useGame();
  const wallet = useGameWallet();
  const islandSending = useIslandSending();
  const { sendTransaction } = useSendTransaction();
  const store = useMemo(() => storeOf(chain.roundId), [chain.roundId]);
  const subscribe = useCallback(
    (listener: () => void) => {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
    [store],
  );
  const state = useSyncExternalStore(subscribe, () => store.state, () => store.state);

  const facts = useMemo<RoundFacts>(
    () => ({ chain, books, engine: game.phase, islandSending, wallet: wallet?.player ?? null }),
    [chain, books, game.phase, islandSending, wallet],
  );
  const latest = useRef({ facts, sendTransaction, onChanged, playAsGuest: game.playAsGuest });
  useEffect(() => {
    latest.current = { facts, sendTransaction, onChanged, playAsGuest: game.playAsGuest };
  });

  useEffect(() => {
    dispatch(store, { type: "engine", phase: game.phase, signedIn: wallet !== null });
  }, [store, game.phase, wallet]);

  useEffect(() => {
    const action = nextAction(store.state, facts);
    if (action === null) return;
    if (action.kind === "sign-in") {
      dispatch(store, { type: "begin", action });
      latest.current.playAsGuest();
      return;
    }
    if (action.kind === "notify") {
      dispatch(store, { type: "begin", action });
      latest.current.onChanged();
      dispatch(store, { type: "notified" });
      return;
    }
    if (wallet === null) return;
    // Begun in the store before anything is sent: React's double effect run in development and a remount both
    // read the store, so neither can start the same action twice.
    dispatch(store, { type: "begin", action });
    const send: SponsoredSend = (input, options) => {
      dispatch(store, { type: "sending" });
      return latest.current.sendTransaction(input, options);
    };
    void carryOut(action, sessionFor(wallet, send)).then((event) => dispatch(store, event));
  }, [store, state, facts, wallet]);

  useEffect(
    () => () => {
      // Leaving the page drops a finished or failed result; a run still going is kept for the remount.
      const { run, error } = store.state;
      if (run !== null && !run.done && error === null) return;
      store.state = initialRoundState;
      for (const listener of store.listeners) listener();
    },
    [store],
  );

  const press = useCallback((p: RoundPress) => dispatch(store, { type: "press", press: p, facts: latest.current.facts }), [store]);
  const reveal = useCallback(() => press({ kind: "reveal" }), [press]);
  const publish = useCallback((bookId: number) => press({ kind: "publish", bookId }), [press]);
  const retry = useCallback(() => press({ kind: "retry" }), [press]);

  return { ...viewOf(state, facts), reveal, publish, retry };
}
