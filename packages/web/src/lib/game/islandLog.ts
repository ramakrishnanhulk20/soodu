import type { Address, Hex, PublicClient } from "viem";
// Straight from the ABI file rather than contracts.ts, whose "@/" imports node's test runner cannot resolve.
import { abi as islandAbi, address as ISLAND_ADDRESS } from "../../data/abi/SharedIsland.ts";
import { TEAM_WALLETS } from "../../data/team.ts";
import { type BookChain, type IslandChain, openRoundBooks, readIsland } from "./island.ts";

/**
 * The landing page's view of the shared island: the open round with its books, and the rounds already won. Every
 * number and row comes from the island's storage at one block, read in the visitor's browser, with no sign-in and
 * no request to Zama's relayer (manual 6j). The pot's amount is not here: the chain holds it as an encrypted
 * number, and the page opens it only when the visitor asks.
 */

export type RacingBook = { bookId: number; player: Address; digs: number };

export type WonRound = {
  roundId: bigint;
  winner: Address;
  winningBook: number;
  /** Books bought in the round, counted or not. */
  books: number;
  /** The treasure's square once the round is revealed, null while it is sealed. */
  treasure: number | null;
};

export type IslandLog = {
  /** The block every number was read at. */
  block: bigint;
  /** Null when no round is open, which happens only after a settle made while new rounds were paused. */
  open: { roundId: bigint; pot: Hex; books: RacingBook[]; digs: number } | null;
  /** Rounds that have a winner. */
  won: number;
  /** Won rounds whose winner is not one of the team's own wallets. */
  outside: number;
  /** The newest round whose treasure is revealed: the one worth checking first. Null when there is none. */
  featured: bigint | null;
  /** Newest first. */
  rounds: WonRound[];
};

const ISLAND = { address: ISLAND_ADDRESS, abi: islandAbi } as const;
/** One multicall carries this many roundOf reads. */
const CHUNK = 200;
/** The counts cover at most this many of the newest rounds. */
export const COUNTED_AT_MOST = 1_000;
const WON = 2;
const REVEALED = 4;

/** A cUSDT amount in base units as a person reads it: 105000000 is "105", 5500000 is "5.5". */
export function cusdtText(units: bigint): string {
  const whole = units / 1_000_000n;
  const fraction = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}

/** The open round's books and the won rounds as the page shows them. `books` and `won` may be in any order. */
export function summarizeIsland(
  island: Pick<IslandChain, "readAt" | "round">,
  books: readonly Pick<BookChain, "bookId" | "player" | "digs">[],
  won: readonly WonRound[],
  shown: number,
  team: readonly string[] = TEAM_WALLETS,
): IslandLog {
  const newestFirst = [...won].sort((a, b) => (a.roundId < b.roundId ? 1 : a.roundId > b.roundId ? -1 : 0));
  // Addresses come back from the chain in mixed case, so both sides are compared in lower case.
  const ours = new Set(team.map((wallet) => wallet.toLowerCase()));
  const racing = [...books].sort((a, b) => b.bookId - a.bookId).map(({ bookId, player, digs }) => ({ bookId, player, digs }));
  return {
    block: island.readAt,
    open:
      island.round === null
        ? null
        : { roundId: island.round.roundId, pot: island.round.handles.pot, books: racing, digs: racing.reduce((sum, book) => sum + book.digs, 0) },
    won: newestFirst.length,
    outside: newestFirst.filter((round) => !ours.has(round.winner.toLowerCase())).length,
    featured: newestFirst.find((round) => round.treasure !== null)?.roundId ?? null,
    rounds: newestFirst.slice(0, shown),
  };
}

/**
 * Reads the island, the open round's books and every won round (the newest COUNTED_AT_MOST at most) at one block.
 * Rounds settle in order and at most one is open, so the won rounds are every round before the open one.
 */
export async function readIslandLog(client: PublicClient, shown: number): Promise<IslandLog> {
  const island = await readIsland(client);
  const newest = island.openRoundId === 0n ? island.roundCount : island.openRoundId - 1n;
  const first = newest > BigInt(COUNTED_AT_MOST) ? newest - BigInt(COUNTED_AT_MOST) + 1n : 1n;
  const ids: bigint[] = [];
  for (let id = newest; id >= first; id--) ids.push(id);

  const readWon = async (): Promise<WonRound[]> => {
    const won: WonRound[] = [];
    for (let at = 0; at < ids.length; at += CHUNK) {
      const slice = ids.slice(at, at + CHUNK);
      const answers = await client.multicall({
        contracts: slice.map((id) => ({ ...ISLAND, functionName: "roundOf", args: [id] }) as const),
        allowFailure: false,
        blockNumber: island.readAt,
      });
      slice.forEach((roundId, i) => {
        const [stage, winner, winningBook, books, , , , clearTreasure] = answers[i] as readonly [number, Address, number, number, bigint, bigint, boolean, number];
        if (stage < WON || stage > REVEALED) throw new Error(`round ${roundId} is before the open round and has no winner`);
        won.push({ roundId, winner, winningBook, books, treasure: stage === REVEALED ? clearTreasure : null });
      });
    }
    return won;
  };

  const [books, won] = await Promise.all([openRoundBooks(client, island), readWon()]);
  return summarizeIsland(island, books, won, shown);
}
