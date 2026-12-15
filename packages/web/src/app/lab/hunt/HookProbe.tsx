"use client";

import { useEffect, useSyncExternalStore } from "react";
import { type PublicClient, createPublicClient } from "viem";
import { sepolia } from "viem/chains";
import { GameProviders, useGameWallet } from "@/components/providers/GameProviders";
import { SOLO_HUNT } from "@/lib/game/contracts";
import { type HuntChain, UnknownHuntError, parseHuntId, readHunt } from "@/lib/game/reveal";
import { timings } from "@/lib/game/timing";
import { useGame } from "@/lib/game/useGame";
import { type HuntActionView, useHuntActions } from "@/lib/game/useHuntActions";
import { chainTransport } from "@/lib/game/rpc";
import { NO_HUNT, chainLines, createStore, cspCount, idParam, plain } from "./probe";

type Mode = "reveal" | "publish" | null;
type Seen = Omit<HuntActionView, "error"> & { error: string | null; at: number };
type Trace = {
  status: "reading" | "ready" | "pressed" | "settled" | "failed";
  message: string | null;
  before: HuntChain | null;
  chain: HuntChain | null;
  /** onChanged calls, and the chain reads each one led to. */
  changed: number;
  rereads: number;
  pressedAt: number | null;
  seen: Seen[];
};

const store = createStore<Trace>({ status: "reading", message: null, before: null, chain: null, changed: 0, rereads: 0, pressedAt: null, seen: [] });
const update = (patch: Partial<Trace>) => store.set({ ...store.get(), ...patch });
const REREAD_TRIES = 10;
const REREAD_MS = 3_000;
const SETTLE_MS = 6_000;

let client: PublicClient | null = null;
let loading = false;
let pressed = false;

async function load(): Promise<void> {
  client ??= createPublicClient({ chain: sepolia, transport: chainTransport() }) as PublicClient;
  try {
    const huntCount = await client.readContract({ ...SOLO_HUNT, functionName: "huntCount" });
    const huntId = parseHuntId(idParam(), huntCount);
    if (huntId === null) throw new UnknownHuntError();
    const chain = await readHunt(client, huntId);
    update({ status: "ready", before: chain, chain });
  } catch (error) {
    update({ status: "failed", message: error instanceof UnknownHuntError ? NO_HUNT : "The network did not answer. Try again." });
  }
}

/** The screen's own check again, here a plain chain read repeated until the node has seen the change land. */
async function onChanged(): Promise<void> {
  update({ changed: store.get().changed + 1 });
  const before = store.get().chain;
  if (client === null || before === null) return;
  try {
    let chain = await readHunt(client, before.huntId);
    for (let attempt = 1; attempt < REREAD_TRIES && chain.stage === before.stage && chain.published === before.published; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, REREAD_MS));
      chain = await readHunt(client, before.huntId);
    }
    update({ chain, rereads: store.get().rereads + 1 });
  } catch {
    update({ message: "The network did not answer. Try again." });
  }
}

const changed = () => void onChanged();

function seenOf(view: HuntActionView): Seen {
  const pressedAt = store.get().pressedAt;
  return { ...view, error: view.error === null ? null : `${view.error.code}: ${view.error.message}`, at: pressedAt === null ? 0 : Date.now() - pressedAt };
}

const sameView = (a: Seen, b: Seen) =>
  a.phase === b.phase && a.step === b.step && a.error === b.error && a.signedIn === b.signedIn && a.isPlayer === b.isPlayer && a.canReveal === b.canReveal && a.canPublish === b.canPublish;

/** The hook probe under Privy and the game engine. SendLoader imports this lazily, so only this mode loads it with ?hook=1. */
export function HookProbe({ mode }: { mode: Mode }) {
  return (
    <GameProviders>
      <HookPage mode={mode} />
    </GameProviders>
  );
}

function HookPage({ mode }: { mode: Mode }) {
  const record = useSyncExternalStore(store.subscribe, store.get, () => store.initial);

  useEffect(() => {
    if (loading) return;
    loading = true;
    void load();
  }, []);

  return (
    <main className="min-h-screen px-[6vw] py-16 text-cream">
      <h1 className="face-display text-[28px]">Hunt probe: hook{mode === null ? "" : `, ${mode}`}</h1>
      <p className="mt-3 max-w-[60ch] text-[15px] text-mauve">
        The check page&apos;s reveal and publish actions through useHuntActions, with real sends on Sepolia.
      </p>
      {record.message !== null ? (
        <p id="hunt-message" className="mt-4 text-[16px] text-coral">
          {record.message}
        </p>
      ) : null}
      {record.chain !== null ? <HookRun chain={record.chain} mode={mode} record={record} /> : <p className="mt-6 font-mono text-[13px] text-mauve">{record.status}</p>}
    </main>
  );
}

const buttonClass =
  "rounded border border-mauve px-4 py-2 text-[15px] font-semibold text-cream transition-colors duration-150 hover:bg-dusk-2 disabled:cursor-not-allowed disabled:opacity-40";

function HookRun({ chain, mode, record }: { chain: HuntChain; mode: Mode; record: Trace }) {
  const actions = useHuntActions(chain, changed);
  const game = useGame();
  const wallet = useGameWallet();
  const { reveal, publish, retry, ...view } = actions;

  useEffect(() => {
    const now = seenOf(view);
    const seen = store.get().seen;
    const last = seen.at(-1);
    if (last === undefined || !sameView(last, now)) update({ seen: [...seen, now] });
  });

  useEffect(() => {
    if (mode === null || pressed) return;
    // A non-player's refusal proves something only once the guest from the reveal is signed in again.
    if (mode === "publish" && !view.signedIn) return;
    pressed = true;
    update({ status: "pressed", pressedAt: Date.now() });
    if (mode === "reveal") reveal();
    else publish();
    if (mode === "publish") setTimeout(() => update({ status: "settled" }), SETTLE_MS);
  });

  useEffect(() => {
    const revealSettled = mode === "reveal" && (view.phase === "failed" || (view.phase === "done" && record.rereads === record.changed && record.changed > 0));
    if (revealSettled && store.get().status === "pressed") update({ status: "settled" });
  });

  const done = record.status === "settled" || record.status === "failed";
  useEffect(() => {
    window.__sooduHuntProbe = {
      mode: `hook-${mode ?? "none"}`,
      id: idParam(),
      status: record.status,
      done,
      message: record.message,
      player: wallet?.player ?? null,
      enginePhase: game.phase,
      view: { ...view },
      seen: record.seen,
      changed: record.changed,
      rereads: record.rereads,
      before: plain(record.before),
      after: plain(record.chain),
      timings: timings(),
      cspViolations: cspCount(),
    };
  });

  return (
    <>
      <div className="mt-6 flex gap-3">
        <button type="button" className={buttonClass} disabled={!view.canReveal} onClick={reveal}>
          Reveal
        </button>
        <button type="button" className={buttonClass} disabled={!view.canPublish} onClick={publish}>
          Publish
        </button>
        <button type="button" className={buttonClass} disabled={view.phase !== "failed"} onClick={retry}>
          Retry
        </button>
      </div>
      <p className="mt-6 font-mono text-[13px] text-mauve">
        {game.phase}, {view.phase}
        {view.step !== null ? `, ${view.step}` : ""}
      </p>
      {view.error !== null ? (
        <p id="hook-error" className="mt-4 text-[16px] text-coral">
          {view.error.message}
        </p>
      ) : null}
      <ul id="hunt-lines" className="mt-4 text-[15px] leading-7">
        {chainLines(chain).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <pre id="hook-view" className="mt-6 overflow-x-auto font-mono text-[12px] leading-5 text-cream">
        {JSON.stringify(plain({ view, player: wallet?.player ?? null, changed: record.changed, seen: record.seen }), null, 2)}
      </pre>
    </>
  );
}
