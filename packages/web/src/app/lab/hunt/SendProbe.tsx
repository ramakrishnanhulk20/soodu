"use client";

import { useSendTransaction } from "@privy-io/react-auth";
import { useZamaSDK } from "@zama-fhe/react-sdk";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Hex } from "viem";
import { type GameWallet, GameProviders, useGameWallet } from "@/components/providers/GameProviders";
import { type GameSession, GameError, confirmReveal, openTreasure, publishHunt, requestReveal } from "@/lib/game/actions";
import { SOLO_HUNT } from "@/lib/game/contracts";
import { type HuntChain, type HuntCheck, UnknownHuntError, checkHunt, parseHuntId, readHunt } from "@/lib/game/reveal";
import { timings } from "@/lib/game/timing";
import { useGame } from "@/lib/game/useGame";
import { NO_HUNT, chainLines, checkLines, createStore, cspCount, idParam, plain } from "./probe";

type Mode = "reveal" | "publish";
type Step = { name: "request" | "open" | "confirm" | "publish"; hash: Hex | null; detail: string };
type Run = {
  status: "waiting" | "sending" | "done" | "failed";
  message: string | null;
  player: string | null;
  steps: Step[];
  before: HuntChain | null;
  after: HuntChain | null;
  check: HuntCheck | null;
};

const store = createStore<Run>({ status: "waiting", message: null, player: null, steps: [], before: null, after: null, check: null });
const update = (patch: Partial<Run>) => store.set({ ...store.get(), ...patch });
const addStep = (step: Step) => update({ steps: [...store.get().steps, step] });
const AFTER_TRIES = 10;
const AFTER_POLL_MS = 3_000;

function messageOf(error: unknown): string {
  if (error instanceof GameError) return error.message;
  if (error instanceof UnknownHuntError) return NO_HUNT;
  return "Something went wrong.";
}

/** The hunt read again until the node has seen the last send land, so the record shows the stage it made. */
async function readAfter(s: GameSession, huntId: bigint, landed: (chain: HuntChain) => boolean): Promise<HuntChain> {
  let chain = await readHunt(s.publicClient, huntId);
  for (let attempt = 1; attempt < AFTER_TRIES && !landed(chain); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, AFTER_POLL_MS));
    chain = await readHunt(s.publicClient, huntId);
  }
  return chain;
}

/**
 * Request, open and confirm, each by the action the play screen will use. An unverified treasure stops the run
 * before the confirm is signed. Stage 4 unpublished costs no relayer request to check, so the record carries it.
 */
async function reveal(s: GameSession, huntId: bigint, before: HuntChain): Promise<void> {
  if (before.stage === 1) throw new GameError("NotFinished", "This hunt is not finished yet.");
  if (before.stage < 4) {
    const requested = await requestReveal(s, huntId);
    addStep({ name: "request", hash: requested.hash, detail: requested.treasureHandle });
    const opened = await openTreasure(s, requested.treasureHandle);
    addStep({ name: "open", hash: null, detail: `square ${opened.square}, ${opened.verified ? "verified" : "unverified"}` });
    if (!opened.verified) throw new GameError("unverified", "Unverified: Zama's signatures do not match these values.");
    const confirmed = await confirmReveal(s, huntId, opened.square, opened.proof);
    addStep({ name: "confirm", hash: confirmed.hash, detail: `square ${opened.square}` });
  }
  const after = await readAfter(s, huntId, (chain) => chain.stage === 4);
  const check = after.stage === 4 && !after.published ? await checkHunt(s.publicClient, s.sdk, huntId) : null;
  update({ after, check });
}

async function publish(s: GameSession, huntId: bigint): Promise<void> {
  const published = await publishHunt(s, huntId);
  addStep({ name: "publish", hash: published.hash, detail: published.hash === null ? "already published" : "published" });
  update({ after: await readAfter(s, huntId, (chain) => chain.published) });
}

async function run(mode: Mode, s: GameSession): Promise<void> {
  update({ status: "sending", player: s.player });
  try {
    const huntCount = await s.publicClient.readContract({ ...SOLO_HUNT, functionName: "huntCount" });
    const huntId = parseHuntId(idParam(), huntCount);
    if (huntId === null) throw new UnknownHuntError();
    const before = await readHunt(s.publicClient, huntId);
    update({ before });
    await (mode === "reveal" ? reveal(s, huntId, before) : publish(s, huntId));
    update({ status: "done" });
  } catch (error) {
    console.warn(`[hunt] ${mode} failed: ${error instanceof GameError ? error.code : error instanceof Error ? error.name : "unknown"}`);
    update({ status: "failed", message: messageOf(error) });
  }
}

let started = false;

/** Builds the player's session from Privy's sponsored send and the Zama SDK, then runs once the game has loaded. */
function Sender({ mode, wallet, ready }: { mode: Mode; wallet: GameWallet; ready: boolean }) {
  const sdk = useZamaSDK();
  const { sendTransaction } = useSendTransaction();
  const sendRef = useRef(sendTransaction);

  useEffect(() => {
    sendRef.current = sendTransaction;
  });

  useEffect(() => {
    if (!ready || started) return;
    started = true;
    const session: GameSession = { ...wallet, sdk, send: (input, options) => sendRef.current(input, options) };
    void run(mode, session);
  }, [ready, mode, wallet, sdk]);

  return null;
}

/** The send probe under Privy and the game engine. SendLoader imports this lazily, so only the send modes load Privy. */
export function SignedInProbe({ mode }: { mode: Mode }) {
  return (
    <GameProviders>
      <SendProbe mode={mode} />
    </GameProviders>
  );
}

function SendProbe({ mode }: { mode: Mode }) {
  const game = useGame();
  const wallet = useGameWallet();
  const view = useSyncExternalStore(store.subscribe, store.get, () => store.initial);
  const signedOut = game.phase === "signed-out";

  useEffect(() => {
    // Anyone may reveal, so a fresh guest will do; only the hunt's own player may publish.
    if (signedOut && mode === "reveal") game.playAsGuest();
    if (signedOut && mode === "publish" && store.get().status === "waiting") update({ status: "failed", message: "Sign in as the player of this hunt first." });
  });

  useEffect(() => {
    window.__sooduHunt = plain(view.check);
    window.__sooduHuntProbe = {
      mode,
      id: idParam(),
      status: view.status,
      done: view.status === "done" || view.status === "failed",
      ok: view.status === "done",
      message: view.message,
      player: view.player,
      phase: game.phase,
      gameError: game.error?.code ?? null,
      steps: view.steps,
      before: plain(view.before),
      after: plain(view.after),
      timings: timings(),
      cspViolations: cspCount(),
    };
  });

  const ready = game.phase === "ready" || game.phase === "finished";
  const lines = view.check !== null ? checkLines(view.check) : view.after !== null ? chainLines(view.after) : view.before !== null ? chainLines(view.before) : [];
  return (
    <main className="min-h-screen px-[6vw] py-16 text-cream">
      <h1 className="face-display text-[28px]">Hunt probe: {mode}</h1>
      <p className="mt-3 max-w-[60ch] text-[15px] text-mauve">
        Real sends on Sepolia through Privy&apos;s sponsored send, by the same actions the play screen uses.
      </p>
      {wallet !== null ? <Sender mode={mode} wallet={wallet} ready={ready} /> : null}
      <p className="mt-6 font-mono text-[13px] text-mauve">
        {game.phase}, {view.status}
      </p>
      {view.message !== null ? (
        <p id="hunt-message" className="mt-4 text-[16px] text-coral">
          {view.message}
        </p>
      ) : null}
      <ul className="mt-4 text-[15px] leading-7">
        {view.steps.map((step) => (
          <li key={step.name}>
            {step.name}: {step.detail}
            {step.hash !== null ? `, tx ${step.hash}` : ""}
          </li>
        ))}
      </ul>
      <ul id="hunt-lines" className="mt-4 text-[15px] leading-7">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <pre id="hunt-check" className="mt-6 overflow-x-auto font-mono text-[12px] leading-5 text-cream">
        {JSON.stringify(plain(view.check ?? view.after ?? view.before), null, 2)}
      </pre>
    </main>
  );
}
