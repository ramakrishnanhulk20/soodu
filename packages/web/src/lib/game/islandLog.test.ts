// The landing page's island log: its counts, its rows and its one-block read, against a scripted chain.
// Not covered here: the deployed island's real answers, which a separate browser check reads from Sepolia, and
// the pot, which the page opens through Zama's relayer on request.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicClient } from "viem";
import { type WonRound, cusdtText, readIslandLog, summarizeIsland } from "./islandLog.ts";

const P = "0x00000000000000000000000000000000000000aa" as const;
const STRANGER = "0x00000000000000000000000000000000000000Bb" as const;
const H = (n: number): `0x${string}` => `0x${n.toString(16).padStart(64, "0")}`;
const won = (roundId: bigint, treasure: number | null, winner: `0x${string}` = P): WonRound => ({ roundId, winner, winningBook: Number(roundId) * 2, books: 3, treasure });
const openRound = (roundId: bigint) => ({ roundId, handles: { treasure: H(1), marker: H(2), pot: H(3) } }) as Parameters<typeof summarizeIsland>[0]["round"];

test("a cUSDT amount is written without trailing zeros", () => {
  assert.equal(cusdtText(105_000_000n), "105");
  assert.equal(cusdtText(5_500_000n), "5.5");
  assert.equal(cusdtText(0n), "0");
  assert.equal(cusdtText(1n), "0.000001");
  assert.equal(cusdtText(4_500_001n), "4.500001");
});

test("the open round lists its books newest first and adds up their digs", () => {
  const books = [
    { bookId: 7, player: P, digs: 2 },
    { bookId: 9, player: STRANGER, digs: 0 },
    { bookId: 8, player: P, digs: 6 },
  ];
  const log = summarizeIsland({ readAt: 77n, round: openRound(5n) }, books, [], 4);
  assert.equal(log.block, 77n);
  assert.deepEqual(log.open, {
    roundId: 5n,
    pot: H(3),
    books: [
      { bookId: 9, player: STRANGER, digs: 0 },
      { bookId: 8, player: P, digs: 6 },
      { bookId: 7, player: P, digs: 2 },
    ],
    digs: 8,
  });
});

test("with no round open there is no pot and no race, and the won rounds still show", () => {
  const log = summarizeIsland({ readAt: 9n, round: null }, [], [won(1n, 12)], 4);
  assert.equal(log.open, null);
  assert.equal(log.won, 1);
  assert.equal(log.featured, 1n);
});

test("won rounds are counted in full, shown newest first, and the newest revealed one is featured", () => {
  const log = summarizeIsland({ readAt: 9n, round: openRound(6n) }, [], [won(2n, null), won(5n, null), won(1n, 157), won(4n, 71), won(3n, 168)], 3);
  assert.equal(log.won, 5);
  assert.equal(log.featured, 4n);
  assert.deepEqual(
    log.rounds.map((round) => [round.roundId, round.treasure]),
    [
      [5n, null],
      [4n, 71],
      [3n, 168],
    ],
  );
  assert.equal(summarizeIsland({ readAt: 9n, round: null }, [], [won(1n, null), won(2n, null)], 3).featured, null);
  assert.deepEqual(summarizeIsland({ readAt: 9n, round: null }, [], [], 3).rounds, []);
});

test("an outside win is a won round whose winner is not on the team's list, whatever the letter case", () => {
  const team = [P.toUpperCase().replace("0X", "0x")];
  const rounds = [won(1n, 3), won(2n, null, STRANGER), won(3n, 9, STRANGER.toLowerCase() as `0x${string}`), won(4n, null)];
  assert.equal(summarizeIsland({ readAt: 9n, round: null }, [], rounds, 8, team).outside, 2);
  assert.equal(summarizeIsland({ readAt: 9n, round: null }, [], [won(1n, 3), won(4n, null)], 8, team).outside, 0);
});

test("the shipped team list holds the winners of the first four rounds, so those count as ours", () => {
  const winners = ["0x187Fd7bF90833d865A8833944b84Fa96dC808858", "0x8eD8a5851badfB87EB26C3B2d2C56Ac486306cF6", "0x4072E94E66F263EB3BD03f7772bE7E7bE0ca321A", "0x4072e94e66f263eb3bd03f7772be7e7be0ca321a"] as const;
  const rounds = winners.map((winner, i) => won(BigInt(i + 1), null, winner));
  assert.equal(summarizeIsland({ readAt: 1n, round: null }, [], rounds, 8).outside, 0);
  assert.equal(summarizeIsland({ readAt: 1n, round: null }, [], [...rounds, won(5n, null, STRANGER)], 8).outside, 1);
});

type Call = { functionName: string; args?: readonly [bigint | number] };

/** An island with `rounds` rounds, the last one open with one book, every finished round won by P. */
function scripted(rounds: bigint, bookCount: number) {
  const blocks: (bigint | undefined)[] = [];
  const roundReads: number[] = [];
  const answer = ({ functionName, args }: Call): unknown => {
    const id = args?.[0];
    switch (functionName) {
      case "openRoundId":
      case "roundCount":
        return rounds;
      case "bookCount":
        return bookCount;
      case "paused":
        return false;
      case "revealDelay":
        return 96n;
      case "roundOf": {
        const open = id === rounds;
        // Even finished rounds are revealed with their own number as the treasure; odd ones stay sealed.
        const stage = open ? 1 : (id as bigint) % 2n === 0n ? 4 : 2;
        return [stage, open ? "0x0000000000000000000000000000000000000000" : P, open ? 0 : Number(id) + 100, open ? 1 : 2, 10n, open ? 0n : 20n, false, stage === 4 ? Number(id) : 0];
      }
      case "roundHandlesOf":
        return [H(1), H(2), H(Number(id) + 1000)];
      case "bookOf":
        return [STRANGER, rounds, 3, false];
      case "bookHandlesOf":
        return [H(5), [H(6), H(7), H(8)], [H(9), H(10), H(11)], [H(12), H(13), H(14)]];
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };
  const client = {
    getBlockNumber: async () => 500n,
    multicall: async ({ contracts, blockNumber }: { contracts: Call[]; blockNumber: bigint }) => {
      blocks.push(blockNumber);
      if (contracts.every((call) => call.functionName === "roundOf")) roundReads.push(contracts.length);
      return contracts.map(answer);
    },
  } as unknown as PublicClient;
  return { client, blocks, roundReads };
}

test("the island is read at one block: the open round with its books, and every round before it", async () => {
  const { client, blocks } = scripted(5n, 9);
  const log = await readIslandLog(client, 3);
  assert.equal(blocks.length > 0 && blocks.every((block) => block === 500n), true);
  assert.equal(log.block, 500n);
  assert.deepEqual(log.open, { roundId: 5n, pot: H(1005), books: [{ bookId: 9, player: STRANGER, digs: 3 }], digs: 3 });
  assert.equal(log.won, 4);
  assert.equal(log.outside, 4);
  assert.equal(log.featured, 4n);
  assert.deepEqual(
    log.rounds.map((round) => [round.roundId, round.winningBook, round.books, round.treasure]),
    [
      [4n, 104, 2, 4],
      [3n, 103, 2, null],
      [2n, 102, 2, 2],
    ],
  );
});

test("finished rounds are read in multicalls of at most 200", async () => {
  const { client, roundReads } = scripted(451n, 900);
  const log = await readIslandLog(client, 2);
  assert.deepEqual(roundReads, [200, 200, 50]);
  assert.equal(log.won, 450);
  assert.deepEqual(
    log.rounds.map((round) => round.roundId),
    [450n, 449n],
  );
});
