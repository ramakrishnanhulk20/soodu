"use client";

import { useZamaSDK } from "@zama-fhe/react-sdk";
import { useEffect, useRef, useState } from "react";
import { useGameWallet } from "@/components/providers/GameProviders";
import { CUSDT, SOLO_HUNT } from "@/lib/game/contracts";
import { type Game, useGame } from "@/lib/game/useGame";
import { candidatesAfter, clue, dist } from "@/lib/heat";

declare global {
  interface Window {
    __sooduProbe?: unknown;
    __sooduViews?: Record<string, unknown>[];
  }
}

const AUTO_KEY = "soodu:probe-auto";
// Tells this page load apart from the one before the reload, so the resume step only counts after it.
const PAGE_LOAD = typeof crypto === "undefined" ? "server" : crypto.randomUUID();
const PAGE_LOADED_AT = Date.now();
/** How long after a reload the scenario waits for the stored permit before pressing for a new one. */
const PERMIT_GRACE_MS = 20_000;

type AutoStage = "fresh" | "starting" | "dig1" | "reload" | "resumed" | "dig2" | "closing" | "done";
type AutoRecord = {
  stage: AutoStage;
  square1: number | null;
  square2: number | null;
  resumed: { square: number | null; clue: number | null; status: string } | null;
  failedStep: string | null;
  timingsBefore: unknown[];
  reloadFrom: string | null;
};

let cspViolations = 0;
if (typeof document !== "undefined") {
  document.addEventListener("securitypolicyviolation", () => {
    cspViolations++;
  });
}

function randomSquare(): number {
  return crypto.getRandomValues(new Uint8Array(1))[0]!;
}

function readAuto(): AutoRecord | null {
  try {
    const raw = sessionStorage.getItem(AUTO_KEY);
    return raw === null ? null : (JSON.parse(raw) as AutoRecord);
  } catch {
    return null;
  }
}

function writeAuto(record: AutoRecord): void {
  try {
    sessionStorage.setItem(AUTO_KEY, JSON.stringify(record));
  } catch {
    // The auto run then stops at the reload; the manual buttons still work.
  }
}

/** The view as plain JSON, bigints as decimal strings, for the page and for the runner. */
function plain(game: Game): Record<string, unknown> {
  const { playAsGuest, signIn, signOut, showPrivate, getTestMoney, start, dig, stop, retry, newHunt, ...view } = game;
  void [playAsGuest, signIn, signOut, showPrivate, getTestMoney, start, dig, stop, retry, newHunt];
  return JSON.parse(JSON.stringify(view, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value))) as Record<string, unknown>;
}

/**
 * The DONE 5 scenario, one step per view change: a guest, a start (the start-count rule outfits first), dig 1,
 * a reload, the resumed hunt, dig 2 on another square, a stop unless a hit came first, then padding, the
 * finish, the payout and the balance, all run by the engine itself.
 */
function advance(game: Game, record: AutoRecord): AutoRecord {
  const hunt = game.hunt;
  if (game.error !== null) return { ...record, failedStep: `${record.stage}: ${game.error.code}` };
  switch (record.stage) {
    case "fresh":
      if (game.phase === "signed-out") game.playAsGuest();
      if (game.phase === "ready") {
        game.start();
        return { ...record, stage: "starting" };
      }
      return record;
    case "starting":
      if (game.phase === "digging" && hunt !== null && hunt.digs.length === 0) {
        const square1 = randomSquare();
        game.dig(square1);
        return { ...record, stage: "dig1", square1 };
      }
      return record;
    case "dig1":
      if (hunt !== null && hunt.digs.length === 1 && hunt.digs[0]!.status === "done") return { ...record, stage: "reload", timingsBefore: game.timings, reloadFrom: PAGE_LOAD };
      return record;
    case "reload":
      // The runner reloads the page here; after the reload the engine resumes the hunt from the chain. Should the
      // permit not have survived the reload, the clue waits for the player's press, so the scenario presses.
      if (record.reloadFrom !== PAGE_LOAD && Date.now() - PAGE_LOADED_AT > PERMIT_GRACE_MS && !game.hasPermit && hunt !== null && hunt.digs.length === 1 && hunt.digs[0]!.clue === null) {
        game.showPrivate();
      }
      if (record.reloadFrom !== PAGE_LOAD && hunt !== null && hunt.digs.length === 1 && hunt.digs[0]!.status === "done") {
        const dig = hunt.digs[0]!;
        return { ...record, stage: "resumed", resumed: { square: dig.square, clue: dig.clue, status: dig.status } };
      }
      return record;
    case "resumed":
      if (hunt !== null && hunt.hitIndex !== null) return { ...record, stage: "closing" };
      if (game.phase === "digging") {
        let square2 = randomSquare();
        while (square2 === record.square1) square2 = randomSquare();
        game.dig(square2);
        return { ...record, stage: "dig2", square2 };
      }
      return record;
    case "dig2":
      if (hunt !== null && hunt.digs.length === 2 && hunt.digs[1]!.status === "done") {
        if (hunt.hitIndex === null && hunt.canStop) game.stop();
        return { ...record, stage: "closing" };
      }
      return record;
    case "closing":
      if (game.phase === "finished" && game.result !== null && game.result.payout !== null && game.balance !== null) return { ...record, stage: "done" };
      return record;
    case "done":
      return record;
  }
}

type SolveRecord = {
  stage: "fresh" | "playing" | "done";
  picks: { square: number; possible: number; worstCase: number }[];
  failedStep: string | null;
};

function randomBelow(n: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % n;
}

/**
 * The solver's next square, with heat.ts: among the squares still possible, the one whose worst-case clue leaves
 * the fewest possible, ties broken at random. A hit leaves nothing to search, so only clues 0 to 4 count. With no
 * square possible (an unpaid hunt reads 7 everywhere) it falls back to a random square.
 */
function solverPick(digs: readonly { square: number | null; clue: number | null }[]): SolveRecord["picks"][number] {
  const readings = digs.flatMap((dig) => (dig.square !== null && dig.clue !== null ? [{ square: dig.square, clue: dig.clue }] : []));
  const possible = candidatesAfter(readings);
  if (possible.length === 0) return { square: randomBelow(256), possible: 0, worstCase: 0 };
  let best = Infinity;
  let tied: number[] = [];
  for (const square of possible) {
    const left = [0, 0, 0, 0, 0];
    for (const treasure of possible) {
      const reading = clue(dist(treasure, square));
      if (reading < 5) left[reading]!++;
    }
    const worstCase = Math.max(...left);
    if (worstCase < best) {
      best = worstCase;
      tied = [square];
    } else if (worstCase === best) {
      tied.push(square);
    }
  }
  return { square: tied[randomBelow(tied.length)]!, possible: possible.length, worstCase: best };
}

/** The solver scenario: a fresh guest starts and digs the solver's square until a hit or six digs; the engine pads. */
function advanceSolve(game: Game, record: SolveRecord): SolveRecord {
  if (game.error !== null) return { ...record, failedStep: `${record.stage}: ${game.error.code}` };
  const hunt = game.hunt;
  switch (record.stage) {
    case "fresh":
      if (game.phase === "signed-out") game.playAsGuest();
      if (game.phase === "ready") {
        game.start();
        return { ...record, stage: "playing" };
      }
      return record;
    case "playing": {
      if (game.phase === "finished" && game.result !== null && game.result.payout !== null && game.balance !== null) return { ...record, stage: "done" };
      // Pick only once every earlier pick has landed and opened, so one press is never sent twice.
      if (game.phase !== "digging" || hunt === null || hunt.hitIndex !== null) return record;
      if (hunt.digs.length !== record.picks.length || hunt.digs.some((dig) => dig.status !== "done")) return record;
      const pick = solverPick(hunt.digs);
      game.dig(pick.square);
      return { ...record, picks: [...record.picks, pick] };
    }
    case "done":
      return record;
  }
}

/*
 * The solver run and its recording live outside React: the Zama provider mounts above the probe at sign-in,
 * which remounts it, and the recording must keep its first views, the signed-out one included.
 */
let solveRun: { record: SolveRecord; views: Record<string, unknown>[]; lastKey: string | null } | null = null;

/** What a recorded view is compared on: a new entry only when the phase, status, error or the digs change. */
function viewKey(game: Game): string {
  return JSON.stringify({ phase: game.phase, status: game.status, error: game.error, digs: game.hunt?.digs ?? null });
}

function PermitCheck() {
  const sdk = useZamaSDK();
  const [answer, setAnswer] = useState<string>("not asked");
  return (
    <span className="ml-3">
      <button
        type="button"
        className="rounded border border-mauve px-3 py-1 text-[14px] text-cream"
        onClick={() => {
          setAnswer("asking");
          sdk.permits
            .hasPermit([SOLO_HUNT.address, CUSDT.address])
            .then((has) => setAnswer(`answered ${has}`))
            .catch((error: unknown) => {
              console.warn(`[probe] hasPermit failed: ${error instanceof Error ? error.name : "unknown"}`);
              setAnswer("failed");
            });
        }}
      >
        Check permit (no prompt)
      </button>
      <span id="permit-answer" className="ml-2 font-mono text-[14px]">
        {answer}
      </span>
    </span>
  );
}

const buttonClass =
  "rounded border border-mauve px-4 py-2 text-[15px] font-semibold text-cream transition-colors duration-150 hover:bg-dusk-2 disabled:cursor-not-allowed disabled:opacity-40";

export function EngineProbe() {
  const game = useGame();
  const wallet = useGameWallet();
  const [auto, setAuto] = useState<AutoRecord | null>(null);
  const autoRef = useRef<AutoRecord | null>(null);
  const [solve, setSolve] = useState<SolveRecord | null>(null);

  useEffect(() => {
    const mode = new URLSearchParams(window.location.search).get("auto");
    if (mode === "solve") {
      solveRun ??= { record: { stage: "fresh", picks: [], failedStep: null }, views: [], lastKey: null };
      window.__sooduViews = solveRun.views;
      setSolve(solveRun.record);
      return;
    }
    if (mode !== "1") return;
    const stored = readAuto();
    const record: AutoRecord = stored ?? { stage: "fresh", square1: null, square2: null, resumed: null, failedStep: null, timingsBefore: [], reloadFrom: null };
    autoRef.current = record;
    setAuto(record);
  }, []);

  // Declared before the scenario's own effect, so each view is recorded before the scenario presses anything.
  useEffect(() => {
    if (solveRun === null) return;
    const key = viewKey(game);
    if (key === solveRun.lastKey) return;
    solveRun.lastKey = key;
    solveRun.views.push({ t: Date.now() - PAGE_LOADED_AT, ...plain(game) });
  });

  useEffect(() => {
    if (solveRun === null || solveRun.record.failedStep !== null) return;
    const next = advanceSolve(game, solveRun.record);
    if (next !== solveRun.record) {
      solveRun.record = next;
      setSolve(next);
    }
  });

  useEffect(() => {
    if (solve === null) return;
    window.__sooduProbe = {
      mode: "solve",
      stage: solve.stage,
      done: solve.stage === "done" || solve.failedStep !== null,
      ok: solve.stage === "done" && solve.failedStep === null,
      failedStep: solve.failedStep,
      picks: solve.picks,
      view: plain(game),
      timings: game.timings,
      cspViolations,
    };
  });

  useEffect(() => {
    const record = autoRef.current;
    if (record === null || record.failedStep !== null) return;
    const next = advance(game, record);
    if (next !== record) {
      autoRef.current = next;
      writeAuto(next);
      setAuto(next);
    }
  });

  useEffect(() => {
    if (auto === null) return;
    const view = plain(game);
    window.__sooduProbe = {
      stage: auto.stage,
      done: auto.stage === "done" || auto.failedStep !== null,
      ok: auto.stage === "done" && auto.failedStep === null,
      failedStep: auto.failedStep,
      square1: auto.square1,
      square2: auto.square2,
      resumed: auto.resumed,
      view,
      timings: [...auto.timingsBefore, ...game.timings],
      cspViolations,
    };
  });

  const phase = game.phase;
  const canDig = phase === "digging" || phase === "needs-square";

  return (
    <main className="min-h-screen px-[6vw] py-16 text-cream">
      <h1 className="face-display text-[28px]">Engine probe</h1>
      <p className="mt-3 max-w-[60ch] text-[15px] text-mauve">
        Every press goes through useGame: real calls on Sepolia through Privy&apos;s sponsored send and Zama&apos;s browser SDK.
      </p>

      <div className="mt-8 flex flex-wrap gap-3">
        <button type="button" className={buttonClass} disabled={phase !== "signed-out"} onClick={game.playAsGuest}>
          Play as guest
        </button>
        <button type="button" className={buttonClass} disabled={!game.isGuest} onClick={game.signIn}>
          Keep my wallet (Google or email)
        </button>
        <button type="button" className={buttonClass} disabled={game.player === null} onClick={game.signOut}>
          Sign out
        </button>
        <button type="button" className={buttonClass} disabled={game.player === null} onClick={game.showPrivate}>
          Show my clues and balance
        </button>
        <button type="button" className={buttonClass} disabled={phase !== "ready" && phase !== "finished"} onClick={game.getTestMoney}>
          Get 100 test cUSDT
        </button>
        <button type="button" className={buttonClass} disabled={phase !== "ready" && phase !== "finished"} onClick={game.start}>
          Start a hunt
        </button>
        <button type="button" className={buttonClass} disabled={game.hunt === null || !game.hunt.canStop} onClick={game.stop}>
          Stop digging
        </button>
        <button type="button" className={buttonClass} disabled={game.error === null} onClick={game.retry}>
          Retry
        </button>
        <button type="button" className={buttonClass} disabled={phase !== "finished"} onClick={game.newHunt}>
          New hunt
        </button>
        {wallet !== null ? <PermitCheck /> : null}
      </div>

      <p className="mt-6 text-[16px]">
        <span className="font-semibold">{phase}</span>
        {game.status !== null ? <span className="ml-3">{game.status}</span> : null}
        {game.error !== null ? <span className="ml-3 text-coral">{game.error.message}</span> : null}
      </p>

      <div className="mt-6 grid w-fit grid-cols-16 gap-1 font-mono text-[11px]">
        {Array.from({ length: 256 }, (_, square) => (
          <button
            key={square}
            type="button"
            disabled={!canDig}
            onClick={() => game.dig(square)}
            className="h-8 w-8 rounded border border-dusk-2 text-cream hover:bg-dusk-2 disabled:opacity-40"
          >
            {square}
          </button>
        ))}
      </div>

      {auto !== null ? (
        <p className="mt-6 font-mono text-[13px] text-mauve">
          auto {auto.stage}
          {auto.failedStep !== null ? `, stopped at ${auto.failedStep}` : ""}
        </p>
      ) : null}
      {solve !== null ? (
        <p className="mt-6 font-mono text-[13px] text-mauve">
          solve {solve.stage}, squares {solve.picks.map((pick) => pick.square).join(", ") || "none yet"}
          {solve.failedStep !== null ? `, stopped at ${solve.failedStep}` : ""}
        </p>
      ) : null}
      <pre id="game-view" className="mt-6 overflow-x-auto font-mono text-[12px] leading-5 text-cream">
        {JSON.stringify(plain(game), null, 2)}
      </pre>
    </main>
  );
}
