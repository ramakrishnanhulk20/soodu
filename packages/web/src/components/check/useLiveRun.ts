"use client";

import { ZamaSDK } from "@zama-fhe/sdk";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type PublicClient, createPublicClient } from "viem";
import { sepolia } from "viem/chains";
import { abi, address } from "@/data/abi/SoloHunt";
import { type HuntChain, PublicDecryptError, UnknownHuntError, checkHunt, parseHuntId, readHunt } from "@/lib/game/reveal";
import { chainTransport } from "@/lib/game/rpc";
import { buildPublicZamaConfig } from "@/lib/game/zama";
import { type CheckRun, freshRun, unknownRun } from "./types";

const ANY_COUNT = 2n ** 256n - 1n;
const COUNTDOWN_EVERY_MS = 60_000;
const SETTLE_TRIES = 10;
const SETTLE_EVERY_MS = 3_000;

interface Snapshot {
  run: CheckRun;
  huntCount: bigint | null;
}

interface LiveRun {
  snapshot: Snapshot;
  started: boolean;
  listeners: Set<() => void>;
}

// A run lives outside React so that React's double mount in development cannot start the same check twice: the
// relayer is a shared, rate-limited service. One run per address and attempt.
const runs = new Map<string, LiveRun>();
let client: PublicClient | null = null;
let sdk: ZamaSDK | null = null;

function initialRun(idParam: string | null): CheckRun {
  const asked = idParam === null ? null : parseHuntId(idParam, ANY_COUNT);
  return asked === null ? unknownRun(null, true) : freshRun(asked, true);
}

function publish(live: LiveRun, patch: Partial<Snapshot> & { run?: CheckRun }) {
  live.snapshot = { ...live.snapshot, ...patch };
  for (const listener of live.listeners) listener();
}

function update(live: LiveRun, patch: Partial<CheckRun>) {
  publish(live, { run: { ...live.snapshot.run, ...patch } });
}

async function start(live: LiveRun, idParam: string | null) {
  if (live.started) return;
  live.started = true;
  const startedAt = performance.now();
  const asked = live.snapshot.run.huntId;
  if (asked === null) return;
  try {
    client ??= createPublicClient({ chain: sepolia, transport: chainTransport() }) as PublicClient;
    const huntCount = await client.readContract({ address, abi, functionName: "huntCount" });
    publish(live, { huntCount });
    const huntId = parseHuntId(idParam, huntCount);
    if (huntId === null) {
      publish(live, { run: unknownRun(asked, true) });
      return;
    }
    sdk ??= new ZamaSDK(buildPublicZamaConfig({ publicClient: client }));
    // The check reads the hunt itself and only reports a step once it is done. This second read, over the RPC alone,
    // lets the ledger lay out its rows and fill in its details while the check is still running.
    void readHunt(client, huntId).then(
      (chain) => {
        if (live.snapshot.run.chain === null) update(live, { chain });
      },
      () => undefined,
    );
    const check = await checkHunt(client, sdk, huntId, (step) => {
      update(live, { at: { ...live.snapshot.run.at, [step]: Math.round(performance.now() - startedAt) } });
    });
    update(live, { chain: check.chain, check, over: true });
  } catch (error) {
    console.warn(`[check] failed: ${error instanceof Error ? error.name : "unknown"}`);
    const failure = error instanceof UnknownHuntError ? "unknown" : error instanceof PublicDecryptError ? "relayer" : "network";
    update(live, { failure, over: true });
  }
}

function rpcClient(): PublicClient {
  client ??= createPublicClient({ chain: sepolia, transport: chainTransport() }) as PublicClient;
  return client;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface LiveRunOptions {
  /** The real route: a finished hunt still waiting to be revealed counts down, and recheck() is used. */
  watch?: boolean;
}

/**
 * Runs the check for the hunt in the page's address, as a visitor who never signs in: reads from Sepolia and
 * Zama's public decryption only. The run starts after the page is up in the browser, never on the server.
 * With `watch`, a hunt that is finished but not yet due for its reveal is read again every minute over the RPC
 * alone, so the countdown moves, and the check runs again by itself when the wait is over.
 * recheck(before) runs the check again once the chain shows something other than `before`.
 */
export function useLiveRun(
  idParam: string | null,
  options: LiveRunOptions = {},
): { run: CheckRun; huntCount: bigint | null; retry: () => void; recheck: (before: HuntChain) => void } {
  const owner = useId();
  const [attempt, setAttempt] = useState(0);
  const [, bump] = useState(0);
  // Each mounted screen has its own runs, so coming back to a hunt later reads the chain again.
  const key = `${owner}:${idParam ?? ""}#${attempt}`;
  const live = runs.get(key) ?? null;
  const idle = useMemo<Snapshot>(() => ({ run: initialRun(idParam), huntCount: null }), [idParam]);
  const idRef = useRef(idParam);

  useEffect(() => {
    idRef.current = idParam;
  });

  useEffect(() => {
    let entry = runs.get(key);
    if (entry === undefined) {
      entry = { snapshot: { run: initialRun(idParam), huntCount: null }, started: false, listeners: new Set() };
      runs.set(key, entry);
    }
    bump((count) => count + 1);
    void start(entry, idParam);
  }, [key, idParam]);

  const subscribe = useCallback(
    (listener: () => void) => {
      live?.listeners.add(listener);
      return () => {
        live?.listeners.delete(listener);
      };
    },
    [live],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => live?.snapshot ?? null,
    () => null,
  );
  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  const shown = snapshot ?? idle;
  const finished = shown.run.over ? shown.run.check?.chain : undefined;
  const waitingFor = options.watch === true && finished !== undefined && finished.stage === 2 && finished.revealAt !== null && finished.readAt < finished.revealAt ? finished.huntId : null;

  useEffect(() => {
    if (waitingFor === null || live === null) return;
    const entry = live;
    let stopped = false;
    const timer = window.setInterval(() => {
      void readHunt(rpcClient(), waitingFor).then(
        (next) => {
          if (stopped) return;
          const due = next.stage !== 2 || (next.revealAt !== null && next.readAt >= next.revealAt);
          if (due) setAttempt((count) => count + 1);
          else if ((entry.snapshot.run.chain?.readAt ?? 0n) < next.readAt) update(entry, { chain: next });
        },
        () => undefined,
      );
    }, COUNTDOWN_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [waitingFor, live]);

  const recheck = useCallback((before: HuntChain) => {
    void (async () => {
      // A node can answer a block or two behind the one the transaction landed in, so the check waits for the
      // chain to show the change before it reads everything again.
      for (let tries = 1; tries <= SETTLE_TRIES; tries++) {
        try {
          const now = await readHunt(rpcClient(), before.huntId);
          if (now.stage !== before.stage || now.published !== before.published) break;
        } catch {
          // A node that does not answer is waited for like one that has not caught up.
        }
        await wait(SETTLE_EVERY_MS);
      }
      if (idRef.current === before.huntId.toString()) setAttempt((count) => count + 1);
    })();
  }, []);

  return { run: shown.run, huntCount: shown.huntCount, retry, recheck };
}
