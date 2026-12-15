"use client";

import { useSendTransaction } from "@privy-io/react-auth";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Address, PublicClient } from "viem";
import { useGameWired } from "@/components/providers/GameProviders";
import { type GameSession, type OnState, GameError, outfit } from "./actions";
import { type BookChain, type IslandChain, type RoundLog, type Wins, openRoundBooks, pendingPayouts, potsAround, readIsland, readRoundLog, readWins } from "./island";
import {
  buyBook,
  checkCounted,
  claimPot,
  digIsland,
  grantIslandPermit,
  hasIslandPermit,
  keepCounted,
  keptCounted,
  keptIslandSquare,
  openIslandBalance,
  openIslandClue,
  openIslandPayout,
  openNewRound,
  opened,
  readMarker,
  settleRound,
} from "./islandActions";
import {
  type IslandAction,
  type IslandActions,
  type IslandEvent,
  type IslandFacts,
  type IslandPress,
  type IslandState,
  type IslandView,
  type OwnBook,
  initialIslandState,
  nextAction,
  step,
  viewOf,
} from "./islandMachine";
import type { DigStatus } from "./machine";
import type { SponsoredSend } from "./send";
import { diagnostic, useGame } from "./useGame";
import { visitorClient, visitorSdk } from "./visitor";

export type { IslandBookView, IslandDigView, IslandPhase, IslandView } from "./islandMachine";

/** The island as a screen sees it: the machine's view, its presses, and whether the public watch is reading. */
export type Island = IslandView & IslandActions & { watchError: string | null };

/** What anyone can read of the island; the solo engine's phase joins it inside the hook. */
type PublicFacts = Omit<IslandFacts, "solo">;
type Snapshot = { state: IslandState; facts: PublicFacts; watchError: string | null };

const NO_FACTS: PublicFacts = { island: null, books: [], log: null, pot: null, marker: null, lastPot: null, claims: [] };
const FIRST: Snapshot = { state: initialIslandState, facts: NO_FACTS, watchError: null };
/** About one Sepolia block. */
const WATCH_EVERY_MS = 12_000;
const NETWORK_QUIET = "The network did not answer. Trying again.";
const RELAYER_SLOW = "Zama's relayer is slow right now.";

const DIG_STEPS: Record<string, DigStatus> = {
  "Sealing your square": "sealing",
  Digging: "sending",
  "Waiting for the dig to settle": "settling",
};

/*
 * The state lives outside React, one store for the one island. GameProviders mounts the Zama provider above the
 * page once the wallet exists, which remounts the page, so the round on screen and a press made a moment before
 * must carry over instead of starting again. The public watch lives here too: it needs no wallet and no sign-in.
 */
const store = {
  snapshot: FIRST,
  listeners: new Set<() => void>(),
  /** An action is being carried out. Kept here, not in React, so a remount or a double effect run cannot start it twice. */
  running: false,
  /** Told when `running` changes. Apart from `listeners`, whose first member starts the public watch. */
  runningListeners: new Set<() => void>(),
  player: null as Address | null,
  wins: null as Wins | null,
  reading: false,
  readAgain: false,
  timer: null as ReturnType<typeof setInterval> | null,
};

function emit(next: Snapshot): void {
  store.snapshot = next;
  for (const listener of store.listeners) listener();
}

function dispatch(event: IslandEvent): void {
  const state = step(store.snapshot.state, event);
  if (state !== store.snapshot.state) emit({ ...store.snapshot, state });
}

function setRunning(running: boolean): void {
  store.running = running;
  for (const listener of store.runningListeners) listener();
}

function listenToRunning(listener: () => void): () => void {
  store.runningListeners.add(listener);
  return () => {
    store.runningListeners.delete(listener);
  };
}

/**
 * Whether the island engine is carrying out an action right now, for another hook that sends from the same wallet
 * (useRoundActions). It only listens: it does not start the public watch, so a page without the island pays nothing.
 */
export function useIslandSending(): boolean {
  return useSyncExternalStore(
    listenToRunning,
    () => store.running,
    () => false,
  );
}

function setFacts(change: Partial<PublicFacts>, watchError: string | null = store.snapshot.watchError): void {
  emit({ ...store.snapshot, facts: { ...store.snapshot.facts, ...change }, watchError });
}

/** The player's books among the open round's, with the squares and the counted flag this browser kept for them. */
function ownBooks(player: Address, books: readonly BookChain[], log: RoundLog | null): OwnBook[] {
  return books
    .filter((book) => book.player.toLowerCase() === player.toLowerCase())
    .map((chain) => {
      const squares = chain.handles.squares.map((handleOnChain, digIndex) => keptIslandSquare({ player, bookId: chain.bookId, digIndex, handleOnChain }) ?? null);
      const pot = log === null ? null : (potsAround(log, chain.bookId)?.after ?? null);
      return { chain, squares, counted: pot === null ? null : keptCounted({ player, bookId: chain.bookId, potOnChain: pot }) };
    });
}

/**
 * Opens what is public about the round: its pot, the pot the last round paid, and its marker. Each handle is asked
 * of the relayer once per page (islandActions' `opened`), the pots together and the marker alone, since a settle
 * carries the marker's proof.
 */
async function openPublic(client: PublicClient, island: IslandChain): Promise<void> {
  const sdk = visitorSdk();
  const round = island.round;
  const last = island.last;
  const jobs: Promise<void>[] = [];
  const pots = [round?.handles.pot, last?.handles.pot].filter((handle) => handle !== undefined);
  if (pots.length > 0) {
    jobs.push(
      opened.pots(client, sdk, pots).then((values) => {
        const potOf = (handle: (typeof pots)[number] | undefined) => {
          const at = handle === undefined ? -1 : pots.indexOf(handle);
          const value = values[at];
          return handle === undefined || value === undefined ? null : { handle, value: value.value, verified: value.verified };
        };
        setFacts({ pot: potOf(round?.handles.pot), lastPot: potOf(last?.handles.pot) });
      }),
    );
  }
  if (round !== null) {
    const handle = round.handles.marker;
    jobs.push(opened.marker(client, sdk, handle).then((found) => setFacts({ marker: { handle, value: found.winningBook, verified: found.verified } })));
  }
  const done = await Promise.allSettled(jobs);
  const failed = done.find((job) => job.status === "rejected");
  if (failed !== undefined) {
    console.warn(`[island] a public value did not open: ${diagnostic(failed.reason)}`);
    setFacts({}, RELAYER_SLOW);
  }
}

/**
 * One read of the island for everyone: the round and its books from storage at one block, the round's events
 * checked against that storage, and, for a signed-in player, the pots that still wait for them. The chain facts go
 * on screen first; the public values follow, since Zama takes seconds to open a new one.
 */
async function readOnce(): Promise<void> {
  if (store.reading) {
    store.readAgain = true;
    return;
  }
  store.reading = true;
  const player = store.player;
  try {
    const client = visitorClient();
    const island = await readIsland(client);
    const books = await openRoundBooks(client, island);
    const log = island.round === null ? null : await readRoundLog(client, island.round, { books, previous: store.snapshot.facts.log });
    let claims: bigint[] = [];
    if (player !== null) {
      store.wins = await readWins(client, player, island.readAt, store.wins);
      claims = await pendingPayouts(client, store.wins, island.readAt);
    }
    // The account changed while this read was out: its claims belong to someone else, so the next read replaces it.
    if (store.player !== player) return;
    setFacts({ island, books, log, claims }, null);
    if (player !== null) dispatch({ type: "books", roundId: island.openRoundId, books: ownBooks(player, books, log) });
    await openPublic(client, island);
  } catch (error) {
    console.warn(`[island] the watch could not read: ${diagnostic(error)}`);
    setFacts({}, NETWORK_QUIET);
  } finally {
    store.reading = false;
    if (store.readAgain) {
      store.readAgain = false;
      void readOnce();
    }
  }
}

function subscribe(listener: () => void): () => void {
  store.listeners.add(listener);
  if (store.timer === null) {
    void readOnce();
    store.timer = setInterval(() => {
      // A hidden tab reads nothing; it catches up the moment it is shown again.
      if (document.visibilityState !== "hidden") void readOnce();
    }, WATCH_EVERY_MS);
    document.addEventListener("visibilitychange", readWhenShown);
  }
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size > 0 || store.timer === null) return;
    clearInterval(store.timer);
    store.timer = null;
    document.removeEventListener("visibilitychange", readWhenShown);
  };
}

function readWhenShown(): void {
  if (document.visibilityState === "visible") void readOnce();
}

/** Events after which the chain holds something this page has not read yet. */
const MOVED: ReadonlySet<IslandEvent["type"]> = new Set<IslandEvent["type"]>(["bought", "dug", "settled", "settled-elsewhere", "claimed", "round-opened"]);

/** Carries out one action the machine asked for and turns its outcome into the event that answers it. */
async function carryOut(action: IslandAction, s: GameSession, facts: PublicFacts, progress: (status: string, dig?: DigStatus) => void): Promise<IslandEvent> {
  const onState: OnState = (status) => progress(status, DIG_STEPS[status]);
  try {
    switch (action.kind) {
      case "permit":
        await grantIslandPermit(s);
        return { type: "permit-granted" };
      case "outfit": {
        const done = await outfit(s, onState);
        return { type: "outfitted", block: done.block };
      }
      case "buy": {
        const bought = await buyBook(s, onState, { afterBlock: action.afterBlock });
        return { type: "bought", roundId: bought.roundId, bookId: bought.bookId, block: bought.block };
      }
      case "count": {
        const entry = facts.log?.entries.find((e) => e.kind === "book" && e.bookId === action.bookId);
        const counted = await checkCounted(s, { bookId: action.bookId, before: action.before, after: action.after, afterBlock: entry?.block ?? null });
        if (counted !== null) keepCounted({ player: s.player, bookId: action.bookId, pot: action.after, counted });
        return { type: "counted", bookId: action.bookId, counted };
      }
      case "dig": {
        const dug = await digIsland(s, { bookId: action.bookId, square: action.square }, onState);
        return {
          type: "dug",
          bookId: action.bookId,
          index: dug.digIndex,
          square: action.square,
          squareHandle: dug.squareHandle,
          clueHandle: dug.clueHandle,
          markerHandle: dug.markerHandle,
          hash: dug.hash,
          block: dug.block,
        };
      }
      case "open": {
        const value = action.value;
        if (value.kind === "clue") return { type: "opened", value, amount: BigInt(await openIslandClue(s, value.handle)) };
        if (value.kind === "marker") {
          const found = await readMarker(s, value.handle);
          return { type: "opened", value, amount: BigInt(found.winningBook), proof: found.proof };
        }
        if (value.kind === "payout") return { type: "opened", value, amount: await openIslandPayout(s, value.handle, value.afterBlock) };
        return { type: "opened", value, amount: await openIslandBalance(s, { afterBlock: value.afterBlock }) };
      }
      case "settle": {
        const known = action.winningBook !== null && action.proof !== null ? { winningBook: action.winningBook, proof: action.proof } : null;
        const done = await settleRound(s, action.place, known);
        if (done.elsewhere) return { type: "settled-elsewhere", roundId: done.roundId };
        console.info(`[island] round ${done.roundId} settled in ${done.hash}`);
        return { type: "settled", roundId: done.roundId, winningBook: done.winningBook, winner: done.winner, deferred: done.deferred, payoutHandle: done.payoutHandle, block: done.block };
      }
      case "claim": {
        const done = await claimPot(s, action.roundId);
        return { type: "claimed", roundId: action.roundId, payoutHandle: done.payoutHandle, block: done.block };
      }
      case "open-round":
        await openNewRound(s);
        return { type: "round-opened" };
    }
  } catch (error) {
    console.warn(`[island] ${action.kind} failed: ${diagnostic(error)}`);
    if (error instanceof GameError) return { type: "failed", action, code: error.code, message: error.message, resend: error.retry !== undefined };
    return { type: "failed", action, code: "unknown", message: "Something went wrong.", resend: false };
  }
}

/**
 * The shared island for a screen (ARCHITECTURE j). Must be used under GameProviders. Anyone sees the round, its
 * pot and who is digging with no sign-in; signing in, with the play engine's own buttons, adds the player's books,
 * clues and sends. Nothing is sent on mount or on a re-render: only a press starts a send, except the finder's own
 * settle, which follows the winning dig by itself (j6). Sends wait while the solo engine is sending from the same
 * wallet.
 */
export function useIsland(): Island {
  const game = useGame();
  const wired = useGameWired();
  const { sendTransaction } = useSendTransaction();
  const snapshot = useSyncExternalStore(subscribe, () => store.snapshot, () => FIRST);

  const sendRef = useRef(sendTransaction);
  useEffect(() => {
    sendRef.current = sendTransaction;
  });

  const session = useMemo<GameSession | null>(() => {
    if (wired === null) return null;
    const send: SponsoredSend = (input, options) => sendRef.current(input, options);
    return { player: wired.wallet.player, walletChainId: wired.wallet.walletChainId, publicClient: wired.wallet.publicClient, sdk: wired.sdk, send };
  }, [wired]);

  const player = session?.player ?? null;
  useEffect(() => {
    if (store.player !== player) {
      store.player = player;
      store.wins = null;
      setFacts({ claims: [] });
    }
    dispatch({ type: "player", player, ready: player !== null });
    if (player !== null) void readOnce();
  }, [player]);

  useEffect(() => {
    if (session === null) return;
    let cancelled = false;
    void hasIslandPermit(session).then((has) => {
      if (!cancelled) dispatch({ type: "permit-known", has });
    });
    return () => {
      cancelled = true;
    };
  }, [session]);

  const facts = useMemo<IslandFacts>(() => ({ ...snapshot.facts, solo: game.phase }), [snapshot.facts, game.phase]);
  const factsRef = useRef(facts);
  useEffect(() => {
    factsRef.current = facts;
  });

  useEffect(() => {
    if (session === null || store.running) return;
    const action = nextAction(snapshot.state, facts);
    if (action === null) return;
    setRunning(true);
    dispatch({ type: "begin", action });
    void carryOut(action, session, snapshot.facts, (status, dig) => dispatch({ type: "progress", status, dig })).then(async (event) => {
      // The permit can have been signed or dropped along the way, whatever the outcome.
      const has = await hasIslandPermit(session);
      setRunning(false);
      dispatch({ type: "permit-known", has });
      dispatch(event);
      if (MOVED.has(event.type)) void readOnce();
    });
  }, [snapshot.state, snapshot.facts, facts, session]);

  const press = useCallback((p: IslandPress) => dispatch({ type: "press", press: p, facts: factsRef.current }), []);

  return {
    ...viewOf(snapshot.state, facts),
    watchError: snapshot.watchError,
    showPrivate: () => press({ kind: "show-private" }),
    getTestMoney: () => press({ kind: "get-test-money" }),
    buy: () => press({ kind: "buy" }),
    dig: (square: number, bookId?: number) => press({ kind: "dig", square, bookId }),
    settle: () => press({ kind: "settle" }),
    claim: (roundId: bigint) => press({ kind: "claim", roundId }),
    openRound: () => press({ kind: "open-round" }),
    retry: () => press({ kind: "retry" }),
    dismiss: () => press({ kind: "dismiss" }),
  };
}
