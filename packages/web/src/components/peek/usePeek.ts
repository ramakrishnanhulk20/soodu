"use client";

import { ZamaSDK } from "@zama-fhe/sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Address, type PublicClient, createPublicClient, createWalletClient } from "viem";
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { abi, address } from "@/data/abi/SoloHunt";
import { type PeekTarget, askAccessList, findSealedHunt, readTarget, tryPrivately, tryPublicly } from "@/lib/game/peek";
import { UnknownHuntError, parseHuntId } from "@/lib/game/reveal";
import { chainTransport } from "@/lib/game/rpc";
import { buildStrangerZamaConfig } from "@/lib/game/zama";
import { type CardId, type CardRun, EMPTY_RUN, cardsOf } from "./model";

export type PeekPhase = "loading" | "ready" | "none" | "unknown" | "failed";

export type PeekState = {
  phase: PeekPhase;
  huntId: bigint | null;
  target: PeekTarget | null;
  runs: Partial<Record<CardId, CardRun>>;
  /** A card is being tried right now. */
  busy: boolean;
  /** The wallet this page made for the visitor, shown once it exists. */
  stranger: Address | null;
};

const INITIAL: PeekState = { phase: "loading", huntId: null, target: null, runs: {}, busy: false, stranger: null };

let client: PublicClient | null = null;
let stranger: PrivateKeyAccount | null = null;
let sdk: ZamaSDK | null = null;

function publicClient(): PublicClient {
  client ??= createPublicClient({ chain: sepolia, transport: chainTransport() }) as PublicClient;
  return client;
}

/**
 * The stranger: a key made in this browser and kept only in this page's memory. It signs the one permit a private
 * decryption needs and nothing else; it never holds a coin and is gone when the page closes.
 */
function strangerAccount(): PrivateKeyAccount {
  stranger ??= privateKeyToAccount(generatePrivateKey());
  return stranger;
}

function strangerSdk(): ZamaSDK {
  if (sdk === null) {
    const walletClient = createWalletClient({ account: strangerAccount(), chain: sepolia, transport: chainTransport() });
    sdk = new ZamaSDK(buildStrangerZamaConfig({ publicClient: publicClient(), walletClient }));
  }
  return sdk;
}

/**
 * Loads the hunt to attack (the one in the address, or the fullest sealed hunt when there is none) and runs the
 * attacks a card at a time, only when the visitor presses. Loading reads the chain and costs nothing.
 */
export function usePeek(idParam: string | null) {
  const [state, setState] = useState<PeekState>(INITIAL);
  const [attempt, setAttempt] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    let live = true;
    setState(INITIAL);
    void (async () => {
      try {
        const reader = publicClient();
        let huntId: bigint | null;
        if (idParam === null) {
          huntId = await findSealedHunt(reader);
          if (huntId === null) {
            if (live) setState({ ...INITIAL, phase: "none" });
            return;
          }
        } else {
          const huntCount = await reader.readContract({ address, abi, functionName: "huntCount" });
          huntId = parseHuntId(idParam, huntCount);
          if (huntId === null) {
            if (live) setState({ ...INITIAL, phase: "unknown" });
            return;
          }
        }
        const target = await readTarget(reader, huntId);
        if (live) setState({ ...INITIAL, phase: "ready", huntId, target, stranger: strangerAccount().address });
      } catch (error) {
        console.warn(`[peek] load failed: ${error instanceof Error ? error.name : "unknown"}`);
        if (live) setState({ ...INITIAL, phase: error instanceof UnknownHuntError ? "unknown" : "failed" });
      }
    })();
    return () => {
      live = false;
    };
  }, [idParam, attempt]);

  const patch = useCallback((id: CardId, change: Partial<CardRun>) => {
    setState((prev) => ({ ...prev, runs: { ...prev.runs, [id]: { ...(prev.runs[id] ?? EMPTY_RUN), ...change } } }));
  }, []);

  /** Tries the given cards one after another: the public open, the stranger's open, then the access list itself. */
  const run = useCallback(
    async (ids: readonly CardId[]) => {
      const { target, busy } = stateRef.current;
      if (target === null || busy) return;
      setState((prev) => ({ ...prev, busy: true }));
      try {
        const cards = cardsOf(target, {}).filter((card) => ids.includes(card.id));
        for (const card of cards) {
          const handles = card.secrets.map((secret) => secret.handle);
          setState((prev) => ({ ...prev, runs: { ...prev.runs, [card.id]: { ...EMPTY_RUN, running: "public" } } }));
          const publicly = await tryPublicly(strangerSdk(), handles);
          patch(card.id, { publicly, running: "private" });
          const privately = await tryPrivately(strangerSdk(), handles);
          patch(card.id, { privately, running: "list" });
          const reader = publicClient();
          const access = await askAccessList(
            reader,
            card.secrets,
            { stranger: strangerAccount().address, player: target.chain.player, owner: target.owner },
            await reader.getBlockNumber({ cacheTime: 0 }),
          ).catch(() => new Map());
          patch(card.id, { access, running: null });
        }
      } finally {
        setState((prev) => ({ ...prev, busy: false }));
      }
    },
    [patch],
  );

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  return { state, run, reload };
}
