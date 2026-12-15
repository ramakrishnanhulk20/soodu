"use client";

import { useEffect, useState } from "react";
import { timings } from "@/lib/game/timing";
import { useGame } from "@/lib/game/useGame";
import { type Island, useIsland } from "@/lib/game/useIsland";
import { type SolverPick, solverPick } from "../solver";

declare global {
  interface Window {
    __sooduIsland?: unknown;
    __sooduIslandViews?: Record<string, unknown>[];
  }
}

const PAGE_LOADED_AT = Date.now();

/*
 * The recording lives outside React: the Zama provider mounts above the probe at sign-in, which remounts it, and
 * the recording must keep its first views, the signed-out one included.
 */
const recording: { views: Record<string, unknown>[]; lastKey: string | null; picks: SolverPick[] } = { views: [], lastKey: null, picks: [] };

/** The view as plain JSON, bigints as decimal strings, for the page and for the runner. */
function plain(island: Island): Record<string, unknown> {
  return JSON.parse(JSON.stringify(island, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : typeof value === "function" ? undefined : value))) as Record<string, unknown>;
}

/** A new recorded entry only when something a player would notice changes, not on every block the watch reads. */
function viewKey(island: Island): string {
  return JSON.stringify(
    { phase: island.phase, status: island.status, error: island.error, round: island.round, books: island.books, result: island.result, claims: island.claims, balance: island.balance, watchError: island.watchError },
    (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
  );
}

const buttonClass =
  "rounded border border-mauve px-4 py-2 text-[15px] font-semibold text-cream transition-colors duration-150 hover:bg-dusk-2 disabled:cursor-not-allowed disabled:opacity-40";

/** A working page for the island engine: every press goes through useIsland, and the view is printed as it is. */
export function IslandProbe() {
  const game = useGame();
  const island = useIsland();
  const [square, setSquare] = useState("");
  const [claimRound, setClaimRound] = useState("");

  useEffect(() => {
    window.__sooduIslandViews = recording.views;
    const key = viewKey(island);
    if (key !== recording.lastKey) {
      recording.lastKey = key;
      recording.views.push({ t: Date.now() - PAGE_LOADED_AT, solo: game.phase, ...plain(island) });
    }
    window.__sooduIsland = { solo: game.phase, view: plain(island), picks: recording.picks, timings: timings() };
  });

  const typed = square === "" ? Number.NaN : Number(square);
  const squareOk = Number.isInteger(typed) && typed >= 0 && typed <= 255;
  // Every clue the player has read in this round narrows the same treasure, whichever book it came from.
  const readings = island.books.filter((book) => book.counted !== false).flatMap((book) => book.digs.map((dig) => ({ square: dig.square, clue: dig.clue })));

  return (
    <main className="min-h-screen px-[6vw] py-16 text-cream">
      <h1 className="face-display text-[28px]">Island engine probe</h1>
      <p className="mt-3 max-w-[60ch] text-[15px] text-mauve">
        Every press goes through useIsland: real calls on Sepolia through Privy&apos;s sponsored send and Zama&apos;s browser SDK.
      </p>
      <p id="probe-line" className="mt-4 font-mono text-[14px]">
        solo {game.phase} | island {island.phase} | {island.status ?? "no status"} | {island.error === null ? "no error" : `${island.error.code}: ${island.error.message}`}
      </p>

      <div className="mt-6 flex flex-wrap gap-3">
        <button type="button" className={buttonClass} disabled={game.phase !== "signed-out"} onClick={game.playAsGuest}>
          Play as guest
        </button>
        <button type="button" className={buttonClass} disabled={island.player === null} onClick={game.signOut}>
          Sign out
        </button>
        <button type="button" className={buttonClass} disabled={island.player === null} onClick={island.showPrivate}>
          Show my clues and balance
        </button>
        <button type="button" className={buttonClass} disabled={island.player === null} onClick={island.getTestMoney}>
          Get 100 test cUSDT
        </button>
        <button type="button" className={buttonClass} disabled={!island.canBuy} onClick={island.buy}>
          Buy a book
        </button>
        <button type="button" className={buttonClass} disabled={!island.canSettle} onClick={island.settle}>
          Close the round
        </button>
        <button type="button" className={buttonClass} disabled={!island.canOpenRound} onClick={island.openRound}>
          Open a round
        </button>
        <button type="button" className={buttonClass} onClick={island.retry}>
          Retry
        </button>
        <button type="button" className={buttonClass} onClick={island.dismiss}>
          Dismiss
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input
          aria-label="Square, 0 to 255"
          className="w-28 rounded border border-mauve bg-transparent px-3 py-2 font-mono text-[15px]"
          inputMode="numeric"
          placeholder="square"
          value={square}
          onChange={(event) => setSquare(event.target.value.trim())}
        />
        <button type="button" className={buttonClass} disabled={!island.canDig || !squareOk} onClick={() => island.dig(typed)}>
          Dig this square
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={!island.canDig}
          onClick={() => {
            const pick = solverPick(readings);
            recording.picks.push(pick);
            island.dig(pick.square);
          }}
        >
          Dig the solver&apos;s square
        </button>
        <input
          aria-label="Round to claim"
          className="w-28 rounded border border-mauve bg-transparent px-3 py-2 font-mono text-[15px]"
          inputMode="numeric"
          placeholder="round"
          value={claimRound}
          onChange={(event) => setClaimRound(event.target.value.trim())}
        />
        <button type="button" className={buttonClass} disabled={island.player === null || !/^[1-9][0-9]*$/.test(claimRound)} onClick={() => island.claim(BigInt(claimRound))}>
          Claim this round&apos;s pot
        </button>
      </div>

      <pre id="probe-view" className="mt-8 overflow-x-auto whitespace-pre-wrap font-mono text-[13px] leading-[1.5] text-mauve">
        {JSON.stringify(plain(island), null, 2)}
      </pre>
    </main>
  );
}
