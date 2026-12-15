"use client";

import { useSendTransaction } from "@privy-io/react-auth";
import { ZamaSDK } from "@zama-fhe/sdk";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { type GameWallet, useGameWallet } from "@/components/providers/GameProviders";
import { type GameSession, GameError, confirmReveal, openTreasure, publishHunt, requestReveal } from "./actions";
import {
  type HuntAction,
  type HuntActionState,
  type HuntActionView,
  type HuntActions,
  type HuntEvent,
  type HuntFacts,
  initialHuntState,
  nextAction,
  step,
  viewOf,
} from "./huntActions";
import type { HuntChain } from "./reveal";
import type { SponsoredSend } from "./send";
import { useGame } from "./useGame";
import { buildPublicZamaConfig } from "./zama";

export type { HuntActionPhase, HuntActionView, HuntActions } from "./huntActions";

type Store = { state: HuntActionState; listeners: Set<() => void> };

/*
 * The state lives outside React, one store per hunt. GameProviders mounts the Zama provider above the page once
 * the wallet exists, which remounts the page, so a reveal pressed while signed out has to carry on after the
 * guest wallet arrives instead of starting over or being lost.
 */
const stores = new Map<string, Store>();

function storeOf(huntId: bigint): Store {
  const fresh: Store = { state: initialHuntState, listeners: new Set() };
  // A server render keeps nothing: the store is only ever written by presses and effects in the browser.
  if (typeof window === "undefined") return fresh;
  const key = huntId.toString();
  const kept = stores.get(key);
  if (kept !== undefined) return kept;
  stores.set(key, fresh);
  return fresh;
}

function dispatch(store: Store, event: HuntEvent): void {
  const next = step(store.state, event);
  if (next === store.state) return;
  store.state = next;
  for (const listener of store.listeners) listener();
}

let publicSdk: ZamaSDK | null = null;

/**
 * The session the engine's actions take. Only openTreasure reads the SDK, for a public decryption, which never
 * signs, so it gets a signerless SDK built on first use. The player's own SDK is reachable only from inside the
 * Zama provider, which is not there until the wallet is. An island round's reveal and publish use it too.
 */
export function sessionFor(wallet: GameWallet, send: SponsoredSend): GameSession {
  return {
    player: wallet.player,
    walletChainId: wallet.walletChainId,
    publicClient: wallet.publicClient,
    send,
    get sdk() {
      publicSdk ??= new ZamaSDK(buildPublicZamaConfig({ publicClient: wallet.publicClient }));
      return publicSdk;
    },
  };
}

type Sending = Extract<HuntAction, { kind: "request" | "open" | "confirm" | "publish" }>;

/** Carries out one action with the engine's own function and turns its outcome into the event that answers it. */
async function carryOut(action: Sending, s: GameSession): Promise<HuntEvent> {
  try {
    switch (action.kind) {
      case "request":
        return { type: "requested", treasureHandle: (await requestReveal(s, action.huntId)).treasureHandle };
      case "open": {
        const opened = await openTreasure(s, action.treasureHandle);
        return { type: "opened", square: opened.square, proof: opened.proof, verified: opened.verified };
      }
      case "confirm":
        await confirmReveal(s, action.huntId, action.square, action.proof);
        return { type: "confirmed" };
      case "publish":
        await publishHunt(s, action.huntId);
        return { type: "published" };
    }
  } catch (error) {
    const code = error instanceof GameError ? error.code : "unknown";
    console.warn(`[hunt] ${action.kind} failed: ${code}`);
    return { type: "failed", action, code, message: error instanceof GameError ? error.message : "Something went wrong." };
  }
}

/**
 * The reveal and publish actions behind a hunt's check page (ARCHITECTURE d9). Must be used under GameProviders.
 * Nothing is sent on mount or on a re-render: only reveal() and publish() start anything, and retry() repeats
 * the last failed action. A reveal pressed while signed out first makes a guest with the play engine's own
 * playAsGuest. `onChanged` is called once after a confirm or a publish lands, so the screen checks the hunt again.
 */
export function useHuntActions(chain: HuntChain, onChanged: () => void): HuntActionView & HuntActions {
  const game = useGame();
  const wallet = useGameWallet();
  const { sendTransaction } = useSendTransaction();
  const store = useMemo(() => storeOf(chain.huntId), [chain.huntId]);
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

  const facts = useMemo<HuntFacts>(() => ({ chain, engine: game.phase, wallet: wallet?.player ?? null }), [chain, game.phase, wallet]);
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
      store.state = initialHuntState;
      for (const listener of store.listeners) listener();
    },
    [store],
  );

  const reveal = useCallback(() => dispatch(store, { type: "press", press: "reveal", facts: latest.current.facts }), [store]);
  const publish = useCallback(() => dispatch(store, { type: "press", press: "publish", facts: latest.current.facts }), [store]);
  const retry = useCallback(() => dispatch(store, { type: "press", press: "retry", facts: latest.current.facts }), [store]);

  return { ...viewOf(state, facts), reveal, publish, retry };
}
