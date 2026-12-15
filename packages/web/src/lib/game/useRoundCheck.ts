"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { UnknownRoundError, readRound } from "./island";
import { IncompleteRoundError, type RoundCheck, checkRound } from "./islandCheck";
import { type CheckStep, type Checked, PublicDecryptError } from "./reveal";
import { diagnostic } from "./useGame";
import { visitorClient, visitorSdk } from "./visitor";

type CheckError = { code: "unknown-round" | "incomplete" | "relayer" | "network"; message: string };

type Snapshot = {
  /** The steps of the running or last check that have finished, in order. */
  steps: CheckStep[];
  /** The last finished check. It stays on screen while a new one runs. */
  check: RoundCheck | null;
  checking: boolean;
  /** Fixed messages only (threat model C8.1). */
  error: CheckError | null;
};

export type RoundCheckView = Snapshot & { again: () => void };

type Store = { snapshot: Snapshot; listeners: Set<() => void>; started: boolean };

const IDLE: Snapshot = { steps: [], check: null, checking: false, error: null };
/** While a round waits for its reveal, its stage and the block are read again this often. */
const WAITING_EVERY_MS = 30_000;

/*
 * The state lives outside React, one store per round: the page remounts when a wallet arrives, and a check that is
 * running or done must not be started again, since each one costs Zama's relayer a request. `known` holds every
 * value a check on this page opened and verified, by handle, so a check after a reveal or a publish asks only for
 * what is new.
 */
const stores = new Map<string, Store>();
const known = new Map<string, Checked<bigint>>();

function storeOf(roundId: bigint): Store {
  const fresh: Store = { snapshot: IDLE, listeners: new Set(), started: false };
  if (typeof window === "undefined") return fresh;
  const key = roundId.toString();
  const kept = stores.get(key);
  if (kept !== undefined) return kept;
  stores.set(key, fresh);
  return fresh;
}

function emit(store: Store, change: Partial<Snapshot>): void {
  store.snapshot = { ...store.snapshot, ...change };
  for (const listener of store.listeners) listener();
}

function explain(error: unknown): CheckError {
  if (error instanceof UnknownRoundError) return { code: "unknown-round", message: "There is no round with that number." };
  // Most often an endpoint whose logs lag its storage: the same check a moment later reads the round whole.
  if (error instanceof IncompleteRoundError) return { code: "incomplete", message: "The round could not be read in full. Try again." };
  if (error instanceof PublicDecryptError) return { code: "relayer", message: "Zama's relayer is slow right now." };
  return { code: "network", message: "The network did not answer. Try again." };
}

function start(store: Store, roundId: bigint): void {
  if (store.snapshot.checking) return;
  store.started = true;
  emit(store, { steps: [], checking: true, error: null });
  checkRound(visitorClient(), visitorSdk(), roundId, (step) => emit(store, { steps: [...store.snapshot.steps, step] }), known).then(
    (check) => emit(store, { check, checking: false }),
    (error: unknown) => {
      console.warn(`[round] the check could not finish: ${diagnostic(error)}`);
      emit(store, { checking: false, error: explain(error) });
    },
  );
}

/** Reads the round's stage and block again, and checks the whole round again only when the stage has moved on. */
async function refresh(store: Store, roundId: bigint): Promise<void> {
  const check = store.snapshot.check;
  if (check === null || store.snapshot.checking) return;
  try {
    const chain = await readRound(visitorClient(), roundId);
    if (store.snapshot.check !== check || store.snapshot.checking) return;
    if (chain.stage !== check.chain.stage) start(store, roundId);
    else emit(store, { check: { ...check, chain } });
  } catch (error) {
    // The next read is half a minute away, and the last check stays on screen.
    console.warn(`[round] the round could not be read again: ${diagnostic(error)}`);
  }
}

/**
 * The check of one island round for a screen (ARCHITECTURE j9), with no sign-in. It starts once per page for a
 * round, however often the screen mounts. While the round waits for its reveal it reads the stage and the block
 * again every half minute, so a countdown runs out on time and someone else's reveal shows up; `again()` runs the
 * whole check again, for after this page's own reveal or publish. `roundId` null checks nothing.
 */
export function useRoundCheck(roundId: bigint | null): RoundCheckView {
  const store = useMemo(() => (roundId === null ? null : storeOf(roundId)), [roundId]);
  const subscribe = useCallback(
    (listener: () => void) => {
      store?.listeners.add(listener);
      return () => {
        store?.listeners.delete(listener);
      };
    },
    [store],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => store?.snapshot ?? IDLE,
    () => IDLE,
  );

  useEffect(() => {
    if (store !== null && roundId !== null && !store.started) start(store, roundId);
  }, [store, roundId]);

  const stage = snapshot.check?.chain.stage ?? null;
  useEffect(() => {
    if (store === null || roundId === null || (stage !== 2 && stage !== 3)) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh(store, roundId);
    }, WAITING_EVERY_MS);
    return () => clearInterval(timer);
  }, [store, roundId, stage]);

  const again = useCallback(() => {
    if (store !== null && roundId !== null) start(store, roundId);
  }, [store, roundId]);

  return { ...snapshot, again };
}
