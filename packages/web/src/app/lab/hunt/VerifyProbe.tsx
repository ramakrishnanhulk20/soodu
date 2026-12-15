"use client";

import { ZamaSDK } from "@zama-fhe/sdk";
import { useEffect, useSyncExternalStore } from "react";
import { type PublicClient, createPublicClient } from "viem";
import { sepolia } from "viem/chains";
import { SOLO_HUNT } from "@/lib/game/contracts";
import { type HuntChain, type HuntCheck, PublicDecryptError, UnknownHuntError, checkHunt, parseHuntId, readHunt } from "@/lib/game/reveal";
import { timings } from "@/lib/game/timing";
import { chainTransport } from "@/lib/game/rpc";
import { buildPublicZamaConfig } from "@/lib/game/zama";
import { NO_HUNT, chainLines, checkLines, createStore, cspCount, idParam, plain } from "./probe";

type View = { status: "idle" | "reading" | "checking" | "done" | "failed"; message: string | null; chain: HuntChain | null; check: HuntCheck | null };

const store = createStore<View>({ status: "idle", message: null, chain: null, check: null });

let client: PublicClient | null = null;
let sdk: ZamaSDK | null = null;

/**
 * Reads the hunt in the URL as a visitor who never signed in. Only `withZama` asks Zama's relayer anything, so
 * a page load without ?auto=verify costs no relayer request until the button is pressed. A bad id stops before
 * the SDK even exists.
 */
async function verify(withZama: boolean): Promise<void> {
  client ??= createPublicClient({ chain: sepolia, transport: chainTransport() }) as PublicClient;
  store.set({ ...store.get(), status: "reading", message: null });
  try {
    const huntCount = await client.readContract({ ...SOLO_HUNT, functionName: "huntCount" });
    const huntId = parseHuntId(idParam(), huntCount);
    if (huntId === null) {
      store.set({ status: "done", message: NO_HUNT, chain: null, check: null });
      return;
    }
    if (!withZama) {
      store.set({ status: "done", message: null, chain: await readHunt(client, huntId), check: null });
      return;
    }
    store.set({ ...store.get(), status: "checking" });
    sdk ??= new ZamaSDK(buildPublicZamaConfig({ publicClient: client }));
    const check = await checkHunt(client, sdk, huntId);
    store.set({ status: "done", message: null, chain: check.chain, check });
  } catch (error) {
    console.warn(`[hunt] verify failed: ${error instanceof Error ? error.name : "unknown"}`);
    const message =
      error instanceof UnknownHuntError ? NO_HUNT : error instanceof PublicDecryptError ? "Zama's relayer is slow right now." : "The network did not answer. Try again.";
    store.set({ status: "failed", message, chain: null, check: null });
  }
}

let started = false;

const buttonClass =
  "rounded border border-mauve px-4 py-2 text-[15px] font-semibold text-cream transition-colors duration-150 hover:bg-dusk-2 disabled:cursor-not-allowed disabled:opacity-40";

export function VerifyProbe() {
  const view = useSyncExternalStore(store.subscribe, store.get, () => store.initial);

  useEffect(() => {
    if (started) return;
    started = true;
    void verify(new URLSearchParams(window.location.search).get("auto") === "verify");
  }, []);

  useEffect(() => {
    window.__sooduHunt = plain(view.check);
    window.__sooduHuntProbe = {
      mode: "verify",
      id: idParam(),
      status: view.status,
      done: view.status === "done" || view.status === "failed",
      message: view.message,
      chain: plain(view.chain),
      timings: timings(),
      cspViolations: cspCount(),
    };
  });

  const lines = view.check !== null ? checkLines(view.check) : view.chain !== null ? chainLines(view.chain) : [];
  const busy = view.status === "reading" || view.status === "checking";
  return (
    <main className="min-h-screen px-[6vw] py-16 text-cream">
      <h1 className="face-display text-[28px]">Hunt probe: verify</h1>
      <p className="mt-3 max-w-[60ch] text-[15px] text-mauve">
        Signed out, with no wallet on the page: reads from Sepolia and Zama&apos;s public decryption only.
      </p>
      <div className="mt-6">
        <button type="button" className={buttonClass} disabled={busy || view.chain === null || view.check !== null} onClick={() => void verify(true)}>
          Check with Zama
        </button>
      </div>
      <p className="mt-6 font-mono text-[13px] text-mauve">{view.status}</p>
      {view.message !== null ? (
        <p id="hunt-message" className="mt-4 text-[16px] text-coral">
          {view.message}
        </p>
      ) : null}
      <ul id="hunt-lines" className="mt-4 text-[15px] leading-7">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <pre id="hunt-check" className="mt-6 overflow-x-auto font-mono text-[12px] leading-5 text-cream">
        {JSON.stringify(plain(view.check ?? view.chain), null, 2)}
      </pre>
    </main>
  );
}
