// How the island is read with no sign-in (ARCHITECTURE j3, j4, j6), run against a scripted chain and a scripted
// Zama relayer. Not covered here: the live relayer, Zama's real KMSVerifier and the real SharedIsland; the island's
// proof scripts in packages/contracts and plays from a real browser show those on Sepolia.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { address as KMS_VERIFIER } from "../../data/abi/KMSVerifier.ts";
import { deployBlock as ISLAND_DEPLOY_BLOCK, address as ISLAND } from "../../data/abi/SharedIsland.ts";
import {
  type BookChain,
  type RoundChain,
  type RoundEntry,
  ASK_AGAIN_AFTER_MS,
  UnknownRoundError,
  countedFrom,
  openMarker,
  openPots,
  openPublicly,
  openRoundBooks,
  parseRoundId,
  pendingPayouts,
  potsAround,
  publicValues,
  readIsland,
  readRound,
  readRoundLog,
  readWins,
  settlePlace,
  verifyEntries,
} from "./island.ts";
import { PublicDecryptError, encodeWords } from "./reveal.ts";

const ALICE: Address = "0x00000000000000000000000000000000000000a1";
const BOB: Address = "0x00000000000000000000000000000000000000b2";
const SPONSOR: Address = "0x00000000000000000000000000000000000000c3";
const OTHER_CONTRACT: Address = "0x00000000000000000000000000000000000000dd";
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const PROOF: Hex = "0x01abcdef";
const handle = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "f")}`;
const ZERO = handle(0);
const OPEN_BLOCK = ISLAND_DEPLOY_BLOCK + 1_000n;
const HEAD = OPEN_BLOCK + 12_000n;

type Round = {
  stage: number;
  winner: Address;
  winningBook: number;
  books: number;
  openBlock: bigint;
  settleBlock: bigint;
  payoutPending: boolean;
  clearTreasure: number;
  treasure: Hex;
  marker: Hex;
  pot: Hex;
};
type Book = { player: Address; roundId: bigint; digs: number; published: boolean; counted: Hex; squares: Hex[]; clues: Hex[]; markers: Hex[] };
type Log = { address: Address; eventName: string; args: Record<string, unknown>; blockNumber: bigint; logIndex: number; transactionHash: Hex };

type World = {
  head: bigint;
  paused: boolean;
  openRoundId: bigint;
  rounds: Map<bigint, Round>;
  books: Map<number, Book>;
  logs: Log[];
  clear: Map<string, bigint>;
  kms: boolean | "revert";
};

const pad = (list: Hex[]) => [...list, ...Array<Hex>(6 - list.length).fill(ZERO)];

/**
 * Round 3 is open. Its story, in chain order: opened with pot 0x300; Alice buys book 7 (pot 0x301); a sponsor
 * deposit (pot 0x302); Bob buys book 8 (pot 0x303); Alice digs twice, Bob once. Round 2 before it is won.
 */
function world(): World {
  const rounds = new Map<bigint, Round>([
    [1n, { stage: 4, winner: ALICE, winningBook: 1, books: 2, openBlock: 100n, settleBlock: 200n, payoutPending: false, clearTreasure: 44, treasure: handle(0x101), marker: handle(0x102), pot: handle(0x103) }],
    [2n, { stage: 2, winner: BOB, winningBook: 5, books: 4, openBlock: 200n, settleBlock: OPEN_BLOCK, payoutPending: true, clearTreasure: 0, treasure: handle(0x201), marker: handle(0x202), pot: handle(0x203) }],
    [3n, { stage: 1, winner: ZERO_ADDRESS, winningBook: 0, books: 2, openBlock: OPEN_BLOCK, settleBlock: 0n, payoutPending: false, clearTreasure: 0, treasure: handle(0x3f0), marker: handle(0x3b3), pot: handle(0x303) }],
  ]);
  const books = new Map<number, Book>([
    [6, { player: BOB, roundId: 2n, digs: 0, published: false, counted: handle(0x60), squares: [], clues: [], markers: [] }],
    [7, { player: ALICE, roundId: 3n, digs: 2, published: false, counted: handle(0x70), squares: [handle(0x71), handle(0x72)], clues: [handle(0x3c1), handle(0x3c2)], markers: [handle(0x3b1), handle(0x3b2)] }],
    [8, { player: BOB, roundId: 3n, digs: 1, published: false, counted: handle(0x80), squares: [handle(0x81)], clues: [handle(0x3c3)], markers: [handle(0x3b3)] }],
  ]);
  const at = (offset: bigint, logIndex: number, n: number) => ({ address: ISLAND as Address, blockNumber: OPEN_BLOCK + offset, logIndex, transactionHash: hash(n) });
  const logs: Log[] = [
    { ...at(0n, 4, 1), eventName: "RoundOpened", args: { roundId: 3n, pot: handle(0x300) } },
    { ...at(10n, 0, 2), eventName: "BookBought", args: { roundId: 3n, bookId: 7, player: ALICE, pot: handle(0x301) } },
    { ...at(5_500n, 2, 3), eventName: "Sponsored", args: { roundId: 3n, sponsor: SPONSOR, amount: 20_000_000n, pot: handle(0x302) } },
    { ...at(5_500n, 9, 4), eventName: "BookBought", args: { roundId: 3n, bookId: 8, player: BOB, pot: handle(0x303) } },
    { ...at(5_600n, 1, 5), eventName: "Dug", args: { roundId: 3n, bookId: 7, digIndex: 0, clue: handle(0x3c1), marker: handle(0x3b1) } },
    { ...at(11_000n, 3, 6), eventName: "Dug", args: { roundId: 3n, bookId: 7, digIndex: 1, clue: handle(0x3c2), marker: handle(0x3b2) } },
    { ...at(11_990n, 0, 7), eventName: "Dug", args: { roundId: 3n, bookId: 8, digIndex: 0, clue: handle(0x3c3), marker: handle(0x3b3) } },
  ];
  return { head: HEAD, paused: false, openRoundId: 3n, rounds, books, logs, clear: new Map(), kms: true };
}

function scripted(w: World) {
  const calls = {
    blocks: [] as (bigint | undefined)[],
    reads: [] as string[],
    windows: [] as { from: bigint; to: bigint }[],
    decrypts: [] as Hex[][],
    kms: [] as { address: string; args: readonly unknown[] }[],
  };
  const read = (functionName: string, args: readonly unknown[] = []): unknown => {
    calls.reads.push(functionName);
    switch (functionName) {
      case "openRoundId":
        return w.openRoundId;
      case "roundCount":
        return BigInt(w.rounds.size);
      case "bookCount":
        return Math.max(0, ...w.books.keys());
      case "paused":
        return w.paused;
      case "revealDelay":
        return 96n;
      case "roundOf": {
        const r = w.rounds.get(args[0] as bigint);
        if (r === undefined) throw new Error("UnknownRound");
        return [r.stage, r.winner, r.winningBook, r.books, r.openBlock, r.settleBlock, r.payoutPending, r.clearTreasure];
      }
      case "roundHandlesOf": {
        const r = w.rounds.get(args[0] as bigint);
        if (r === undefined) throw new Error("UnknownRound");
        return [r.treasure, r.marker, r.pot];
      }
      case "bookOf": {
        const b = w.books.get(args[0] as number);
        if (b === undefined) throw new Error("UnknownBook");
        return [b.player, b.roundId, b.digs, b.published];
      }
      case "bookHandlesOf": {
        const b = w.books.get(args[0] as number);
        if (b === undefined) throw new Error("UnknownBook");
        return [b.counted, pad(b.squares), pad(b.clues), pad(b.markers)];
      }
      default:
        throw new Error(`unscripted read ${functionName}`);
    }
  };
  const client = {
    getBlockNumber: async () => w.head,
    multicall: async ({ contracts, blockNumber }: { contracts: { functionName: string; args?: readonly unknown[] }[]; blockNumber?: bigint }) => {
      calls.blocks.push(blockNumber);
      return contracts.map((call) => read(call.functionName, call.args));
    },
    getLogs: async ({ address, fromBlock, toBlock }: { address: Address; fromBlock: bigint; toBlock: bigint }) => {
      calls.windows.push({ from: fromBlock, to: toBlock });
      // A real node filters by address; the stray log from another contract is handed back anyway, to show the page drops it itself.
      return w.logs.filter((log) => log.blockNumber >= fromBlock && log.blockNumber <= toBlock && (log.address === address || log.address === OTHER_CONTRACT));
    },
    simulateContract: async ({ address, args }: { address: string; args: readonly unknown[] }) => {
      calls.kms.push({ address, args });
      if (w.kms === "revert") throw new Error("execution reverted");
      return { result: w.kms };
    },
  } as unknown as PublicClient;
  const sdk = {
    decryption: {
      decryptPublicValues: async (handles: Hex[]) => {
        calls.decrypts.push(handles);
        const clearValues: Record<string, bigint> = {};
        for (const h of handles) {
          const value = w.clear.get(h);
          if (value !== undefined) clearValues[h] = value;
        }
        return { clearValues, decryptionProof: PROOF };
      },
    },
  } as unknown as ZamaSDK;
  return { client, sdk, calls };
}

const kinds = (entries: readonly RoundEntry[]) => entries.map((entry) => (entry.kind === "dig" ? `dig ${entry.bookId}.${entry.digIndex}` : entry.kind === "book" ? `book ${entry.bookId}` : entry.kind));

async function openRound(w: World): Promise<{ round: RoundChain; books: BookChain[] }> {
  const { client } = scripted(w);
  const island = await readIsland(client);
  return { round: island.round!, books: await openRoundBooks(client, island) };
}

test("the island is read at one block: the counters, the open round and the newest round that is over", async () => {
  const { client, calls } = scripted(world());
  const island = await readIsland(client);
  assert.deepEqual([island.readAt, island.paused, island.openRoundId, island.roundCount, island.bookCount], [HEAD, false, 3n, 3n, 8]);
  assert.deepEqual(calls.blocks, [HEAD, HEAD, HEAD]);
  assert.deepEqual(island.round, {
    roundId: 3n,
    stage: 1,
    winner: null,
    winningBook: 0,
    books: 2,
    openBlock: OPEN_BLOCK,
    settleBlock: null,
    payoutPending: false,
    clearTreasure: null,
    handles: { treasure: handle(0x3f0), marker: handle(0x3b3), pot: handle(0x303) },
    readAt: HEAD,
    revealAt: null,
  });
  assert.deepEqual(
    [island.last?.roundId, island.last?.stage, island.last?.winner, island.last?.winningBook, island.last?.payoutPending, island.last?.revealAt],
    [2n, 2, BOB, 5, true, OPEN_BLOCK + 96n],
  );
  // Stage 2 has no stored treasure to show, whatever the slot holds.
  assert.equal(island.last?.clearTreasure, null);
});

test("with no round open there is no round to play, and the last round of all is the newest finished one", async () => {
  const w = world();
  w.openRoundId = 0n;
  w.rounds.delete(3n);
  const island = await readIsland(scripted(w).client);
  assert.deepEqual([island.round, island.last?.roundId], [null, 2n]);
  w.rounds.clear();
  const empty = await readIsland(scripted(w).client);
  assert.deepEqual([empty.round, empty.last, empty.roundCount], [null, null, 0n]);
});

test("a round id from a URL is a whole number from 1 to the round count, and nothing else", () => {
  assert.deepEqual([parseRoundId("1", 3n), parseRoundId("3", 3n)], [1n, 3n]);
  for (const input of [null, "", "0", "4", "03", "+1", "-1", "1.0", "1e0", " 1", "1 ", "0x1", "one", "१", "9".repeat(79)]) {
    assert.equal(parseRoundId(input, 3n), null, `"${input}" must not be a round id`);
  }
});

test("a round outside 1 to the round count is refused before the round itself is read", async () => {
  for (const roundId of [0n, 4n]) {
    const { client, calls } = scripted(world());
    await assert.rejects(readRound(client, roundId), UnknownRoundError);
    assert.equal(calls.reads.includes("roundOf"), false);
  }
  const revealed = await readRound(scripted(world()).client, 1n);
  assert.deepEqual([revealed.stage, revealed.clearTreasure, revealed.winner, revealed.settleBlock], [4, 44, ALICE, 200n]);
});

test("the open round's books are the newest book ids, read from storage with their handles cut to the digs made", async () => {
  const w = world();
  const { client, calls } = scripted(w);
  const island = await readIsland(client);
  const books = await openRoundBooks(client, island);
  assert.deepEqual(books.map((book) => [book.bookId, book.player, book.digs]), [[7, ALICE, 2], [8, BOB, 1]]);
  assert.deepEqual(books[0]!.handles, { counted: handle(0x70), squares: [handle(0x71), handle(0x72)], clues: [handle(0x3c1), handle(0x3c2)], markers: [handle(0x3b1), handle(0x3b2)] });
  assert.equal(calls.blocks.at(-1), HEAD);
  // A book of another round inside the range means the range rule is broken: nothing is returned.
  w.books.get(7)!.roundId = 2n;
  await assert.rejects(openRoundBooks(scripted(w).client, island), /outside the open round/);
});

test("a round's events come back in chain order, from the island's address and this round only", async () => {
  const w = world();
  w.logs.push(
    { address: OTHER_CONTRACT, eventName: "BookBought", args: { roundId: 3n, bookId: 7, player: BOB, pot: handle(0x999) }, blockNumber: OPEN_BLOCK + 20n, logIndex: 0, transactionHash: hash(90) },
    { address: ISLAND, eventName: "Dug", args: { roundId: 2n, bookId: 6, digIndex: 0, clue: handle(0x2c1), marker: handle(0x2b1) }, blockNumber: OPEN_BLOCK, logIndex: 1, transactionHash: hash(91) },
  );
  const { round, books } = await openRound(w);
  const { client, calls } = scripted(w);
  const log = await readRoundLog(client, round, { books });
  assert.deepEqual(kinds(log.entries), ["opened", "book 7", "sponsor", "book 8", "dig 7.0", "dig 7.1", "dig 8.0"]);
  assert.equal(log.complete, true);
  assert.equal(log.scannedTo, HEAD);
  // 12,001 blocks from the opening to the head: three windows of at most 5,000.
  assert.deepEqual(calls.windows, [
    { from: OPEN_BLOCK, to: OPEN_BLOCK + 4_999n },
    { from: OPEN_BLOCK + 5_000n, to: OPEN_BLOCK + 9_999n },
    { from: OPEN_BLOCK + 10_000n, to: HEAD },
  ]);
});

test("a dig log that storage no longer backs is dropped, and the log then says it is not complete", async () => {
  const w = world();
  // A reorganisation replaced Alice's second dig: storage holds new handles, the old log is still served.
  w.books.get(7)!.clues[1] = handle(0x3d2);
  w.books.get(7)!.markers[1] = handle(0x3e2);
  const { round, books } = await openRound(w);
  const log = await readRoundLog(scripted(w).client, round, { books });
  assert.deepEqual(kinds(log.entries), ["opened", "book 7", "sponsor", "book 8", "dig 7.0", "dig 8.0"]);
  assert.equal(log.complete, false);
});

test("a book log naming another player, a missing book log and a pot that is not the stored one all leave the log incomplete", async () => {
  const wrongPlayer = world();
  wrongPlayer.logs[1]!.args.player = BOB;
  const a = await openRound(wrongPlayer);
  const first = await readRoundLog(scripted(wrongPlayer).client, a.round, { books: a.books });
  assert.deepEqual([kinds(first.entries).includes("book 7"), first.complete], [false, false]);

  const missing = world();
  missing.logs.splice(3, 1);
  const b = await openRound(missing);
  assert.equal((await readRoundLog(scripted(missing).client, b.round, { books: b.books })).complete, false);

  const stalePot = world();
  stalePot.rounds.get(3n)!.pot = handle(0x304);
  const c = await openRound(stalePot);
  assert.equal((await readRoundLog(scripted(stalePot).client, c.round, { books: c.books })).complete, false);

  const staleMarker = world();
  staleMarker.rounds.get(3n)!.marker = handle(0x3b4);
  const d = await openRound(staleMarker);
  assert.equal((await readRoundLog(scripted(staleMarker).client, d.round, { books: d.books })).complete, false);
});

test("two logs for the same dig count as none", () => {
  const w = world();
  const round = { roundId: 3n, stage: 1, books: 2, handles: { treasure: handle(0x3f0), marker: handle(0x3b3), pot: handle(0x303) } } as RoundChain;
  const books: BookChain[] = [7, 8].map((bookId) => {
    const b = w.books.get(bookId)!;
    return { bookId, player: b.player, roundId: b.roundId, digs: b.digs, published: false, handles: { counted: b.counted, squares: b.squares, clues: b.clues, markers: b.markers } };
  });
  const raw: RoundEntry[] = [
    { kind: "opened", pot: handle(0x300), block: 1n, logIndex: 0, tx: hash(1) },
    { kind: "dig", bookId: 8, digIndex: 0, clue: handle(0x3c3), marker: handle(0x3b3), block: 5n, logIndex: 0, tx: hash(2) },
    { kind: "dig", bookId: 8, digIndex: 0, clue: handle(0x3c3), marker: handle(0x3b3), block: 6n, logIndex: 0, tx: hash(3) },
    // The same log read twice, as an overlapping window returns it, is one log.
    { kind: "opened", pot: handle(0x300), block: 1n, logIndex: 0, tx: hash(1) },
  ];
  assert.deepEqual(kinds(verifyEntries(raw, round, books, 10n).entries), ["opened"]);
});

test("a later read fetches only the blocks since the last one, and reads everything again when that does not add up", async () => {
  const w = world();
  const early = { ...w, head: OPEN_BLOCK + 5_700n, logs: w.logs.slice(0, 5), books: new Map(w.books), rounds: new Map(w.rounds) };
  early.books.set(7, { ...w.books.get(7)!, digs: 1 });
  early.books.set(8, { ...w.books.get(8)!, digs: 0 });
  early.rounds.set(3n, { ...w.rounds.get(3n)!, marker: handle(0x3b1) });
  const before = await openRound(early);
  const previous = await readRoundLog(scripted(early).client, before.round, { books: before.books });
  assert.deepEqual([previous.complete, previous.scannedTo], [true, OPEN_BLOCK + 5_700n]);

  const now = await openRound(w);
  const tail = scripted(w);
  const log = await readRoundLog(tail.client, now.round, { books: now.books, previous });
  assert.deepEqual([kinds(log.entries).length, log.complete], [7, true]);
  assert.equal(tail.calls.windows[0]!.from, OPEN_BLOCK + 5_680n);
  assert.equal(tail.calls.windows.length, 2);

  // The earlier read missed a log from before its end, so the tail alone cannot make the round add up.
  const holed = { ...previous, entries: previous.entries.filter((entry) => entry.kind !== "sponsor" && !(entry.kind === "book" && entry.bookId === 7)) };
  const again = scripted(w);
  const whole = await readRoundLog(again.client, now.round, { books: now.books, previous: holed });
  assert.equal(whole.complete, true);
  assert.equal(again.calls.windows.at(-3)!.from, OPEN_BLOCK);
});

test("a finished round is read only up to its settle, and its books are found from its own logs", async () => {
  const w = world();
  const r = w.rounds.get(3n)!;
  Object.assign(r, { stage: 2, winner: BOB, winningBook: 8, settleBlock: OPEN_BLOCK + 11_995n });
  w.openRoundId = 0n;
  const { client, calls } = scripted(w);
  const round = await readRound(client, 3n);
  const log = await readRoundLog(client, round);
  assert.equal(calls.windows.at(-1)!.to, OPEN_BLOCK + 11_995n);
  assert.deepEqual([kinds(log.entries).length, log.complete], [7, true]);
  assert.equal(settlePlace(round, log), null);
});

test("whether a book was counted is read from the pot on either side of it", async () => {
  const w = world();
  const { round, books } = await openRound(w);
  const log = await readRoundLog(scripted(w).client, round, { books });
  assert.deepEqual(potsAround(log, 7), { before: handle(0x300), after: handle(0x301) });
  // Book 8 came after a sponsor deposit: the pot before it is the deposit's, not book 7's.
  assert.deepEqual(potsAround(log, 8), { before: handle(0x302), after: handle(0x303) });
  assert.equal(potsAround(log, 9), null);
  assert.equal(potsAround({ ...log, entries: log.entries.slice(1) }, 7), null);

  assert.equal(countedFrom(9_000_000n, 13_500_000n), true);
  assert.equal(countedFrom(9_000_000n, 9_000_000n), false);
  assert.equal(countedFrom(9_000_000n, 14_000_000n), null);
  assert.equal(countedFrom(9_000_000n, 4_500_000n), null);
});

test("anyone's settle points at the newest dig, and only while its marker is the round's own", async () => {
  const w = world();
  const { round, books } = await openRound(w);
  const log = await readRoundLog(scripted(w).client, round, { books });
  assert.deepEqual(settlePlace(round, log), { roundId: 3n, bookId: 8, digIndex: 0, marker: handle(0x3b3) });
  // A dig landed after the log was read: the round's marker has moved on, so the log is behind.
  assert.equal(settlePlace({ ...round, handles: { ...round.handles, marker: handle(0x3b9) } }, log), null);
  assert.equal(settlePlace(round, { ...log, entries: log.entries.filter((entry) => entry.kind !== "dig") }), null);
  assert.equal(settlePlace({ ...round, stage: 2 }, log), null);
});

test("a public value is verified only when KMSVerifier accepts exactly the handles, the values as this site encodes them, and the proof", async () => {
  const w = world();
  w.clear.set(handle(0x303), 29_000_000n).set(handle(0x3b3), 8n);
  const { client, sdk, calls } = scripted(w);
  const opened = await openPublicly(client, sdk, [handle(0x303), handle(0x3b3)], 2n ** 64n - 1n);
  assert.deepEqual(opened, { values: [29_000_000n, 8n], proof: PROOF, verified: true });
  assert.deepEqual(calls.decrypts, [[handle(0x303), handle(0x3b3)]]);
  assert.deepEqual(calls.kms, [{ address: KMS_VERIFIER, args: [[handle(0x303), handle(0x3b3)], encodeWords([29_000_000n, 8n]), PROOF] }]);

  for (const kms of [false, "revert"] as const) {
    w.kms = kms;
    const refused = scripted(w);
    assert.equal((await openPublicly(refused.client, refused.sdk, [handle(0x303)], 2n ** 64n - 1n)).verified, false);
  }
});

test("a marker is opened alone, so its proof is the one a settle carries, and a value that is no book id is refused", async () => {
  const w = world();
  w.clear.set(handle(0x3b3), 8n);
  const { client, sdk, calls } = scripted(w);
  assert.deepEqual(await openMarker(client, sdk, handle(0x3b3)), { winningBook: 8, proof: PROOF, verified: true });
  assert.deepEqual(calls.decrypts, [[handle(0x3b3)]]);
  assert.deepEqual(calls.kms[0]!.args, [[handle(0x3b3)], encodeWords([8]), PROOF]);

  w.clear.set(handle(0x3b3), 2n ** 32n);
  const tooBig = scripted(w);
  await assert.rejects(openMarker(tooBig.client, tooBig.sdk, handle(0x3b3)), PublicDecryptError);
  assert.equal(tooBig.calls.kms.length, 0);
  await assert.rejects(openMarker(tooBig.client, tooBig.sdk, "0x1234"), PublicDecryptError);
});

test("pots open together in one request and share its verdict", async () => {
  const w = world();
  w.clear.set(handle(0x302), 24_500_000n).set(handle(0x303), 29_000_000n);
  const { client, sdk, calls } = scripted(w);
  const pots = await openPots(client, sdk, [handle(0x302), handle(0x303)]);
  assert.deepEqual(pots, [{ value: 24_500_000n, verified: true }, { value: 29_000_000n, verified: true }]);
  assert.equal(calls.decrypts.length, 1);
  assert.equal(countedFrom(pots[0]!.value, pots[1]!.value), true);
});

test("a public value is asked of the relayer once per handle, however many readers want it", async () => {
  const w = world();
  w.clear.set(handle(0x3b3), 0n).set(handle(0x302), 24_500_000n).set(handle(0x303), 29_000_000n).set(handle(0x304), 33_500_000n);
  const { client, sdk, calls } = scripted(w);
  const kept = publicValues();

  const [first, second] = await Promise.all([kept.marker(client, sdk, handle(0x3b3)), kept.marker(client, sdk, handle(0x3b3))]);
  assert.deepEqual(first, { winningBook: 0, proof: PROOF, verified: true });
  assert.equal(second, first);
  await kept.marker(client, sdk, handle(0x3b3).toUpperCase().replace("0X", "0x") as Hex);
  assert.deepEqual(calls.decrypts, [[handle(0x3b3)]]);

  assert.deepEqual(await kept.pots(client, sdk, [handle(0x302), handle(0x303)]), [{ value: 24_500_000n, verified: true }, { value: 29_000_000n, verified: true }]);
  // Only the pot not opened before goes to the relayer, and the answer comes back in the order asked.
  assert.deepEqual(await kept.pots(client, sdk, [handle(0x304), handle(0x302)]), [{ value: 33_500_000n, verified: true }, { value: 24_500_000n, verified: true }]);
  assert.deepEqual(calls.decrypts.slice(1), [[handle(0x302), handle(0x303)], [handle(0x304)]]);
});

test("a failed or unverified answer stands for a minute, then the relayer is asked again", async () => {
  const w = world();
  w.clear.set(handle(0x3b3), 8n);
  w.kms = false;
  const { client, sdk, calls } = scripted(w);
  let clock = 1_000;
  const kept = publicValues({ now: () => clock });

  assert.equal((await kept.marker(client, sdk, handle(0x3b3))).verified, false);
  clock += ASK_AGAIN_AFTER_MS - 1;
  assert.equal((await kept.marker(client, sdk, handle(0x3b3))).verified, false);
  assert.equal(calls.decrypts.length, 1);
  w.kms = true;
  clock += 1;
  assert.deepEqual(await kept.marker(client, sdk, handle(0x3b3)), { winningBook: 8, proof: PROOF, verified: true });
  clock += 10 * ASK_AGAIN_AFTER_MS;
  await kept.marker(client, sdk, handle(0x3b3));
  assert.equal(calls.decrypts.length, 2);

  // A pot the relayer does not hold fails; the failure is shared, and a minute later the pot is asked for again.
  await assert.rejects(kept.pots(client, sdk, [handle(0x999)]), PublicDecryptError);
  await assert.rejects(kept.pots(client, sdk, [handle(0x999)]), PublicDecryptError);
  assert.equal(calls.decrypts.length, 3);
  w.clear.set(handle(0x999), 5n);
  clock += ASK_AGAIN_AFTER_MS;
  assert.deepEqual(await kept.pots(client, sdk, [handle(0x999)]), [{ value: 5n, verified: true }]);
  assert.equal(calls.decrypts.length, 4);
});

test("the rounds a player won come from the island's own RoundWon logs, and a pot counts as waiting only by storage", async () => {
  const w = world();
  const won = (roundId: bigint, winner: Address, block: bigint, n: number, address: Address = ISLAND): Log => ({
    address,
    eventName: "RoundWon",
    args: { roundId, winningBook: 1, winner, payoutDeferred: true },
    blockNumber: block,
    logIndex: 0,
    transactionHash: hash(n),
  });
  w.logs.push(won(1n, ALICE, ISLAND_DEPLOY_BLOCK + 200n, 21), won(2n, BOB, OPEN_BLOCK, 22), won(3n, BOB, OPEN_BLOCK + 5n, 23, OTHER_CONTRACT));
  const { client, calls } = scripted(w);

  const bob = await readWins(client, BOB, HEAD);
  // Round 3's log comes from another contract and is dropped; the round's own events in the same blocks are no wins.
  assert.deepEqual(bob, { player: BOB, roundIds: [2n], scannedTo: HEAD });
  assert.equal(calls.windows[0]!.from, ISLAND_DEPLOY_BLOCK);
  assert.deepEqual(await pendingPayouts(client, bob, HEAD), [2n]);
  w.rounds.get(2n)!.payoutPending = false;
  assert.deepEqual(await pendingPayouts(client, bob, HEAD), []);

  const alice = await readWins(client, ALICE, HEAD);
  assert.deepEqual(alice.roundIds, [1n]);
  assert.deepEqual(await pendingPayouts(client, alice, HEAD), []);
  // A stale log for a round storage gives to someone else is no claim.
  w.rounds.get(1n)!.payoutPending = true;
  w.rounds.get(1n)!.winner = BOB;
  assert.deepEqual(await pendingPayouts(client, alice, HEAD), []);

  // A later read for the same player starts just behind the last one and keeps what it knew.
  calls.windows.length = 0;
  w.head = HEAD + 50n;
  w.logs.push(won(4n, BOB, HEAD + 40n, 24));
  const later = await readWins(client, BOB, w.head, bob);
  assert.deepEqual(later, { player: BOB, roundIds: [2n, 4n], scannedTo: HEAD + 50n });
  assert.deepEqual(calls.windows, [{ from: HEAD - 20n, to: HEAD + 50n }]);
  // Another player's earlier read is not reused.
  assert.equal((await readWins(client, ALICE, w.head, bob)).roundIds.includes(2n), false);
});

test("a verified answer kept by an earlier page is used without the relayer, and only after KMSVerifier accepts it again", async () => {
  const w = world();
  w.clear.set(handle(0x3b3), 8n).set(handle(0x302), 24_500_000n).set(handle(0x303), 29_000_000n).set(handle(0x304), 33_500_000n);
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };

  const first = scripted(w);
  const before = publicValues({ storage });
  const marker = await before.marker(first.client, first.sdk, handle(0x3b3));
  const pots = await before.pots(first.client, first.sdk, [handle(0x302), handle(0x303)]);
  assert.equal(first.calls.decrypts.length, 2);

  // A new page: nothing in memory, the same storage. No relayer request, one KMSVerifier call per stored answer.
  const second = scripted(w);
  const after = publicValues({ storage });
  assert.deepEqual(await after.marker(second.client, second.sdk, handle(0x3b3)), marker);
  assert.deepEqual(await after.pots(second.client, second.sdk, [handle(0x303), handle(0x302)]), [pots[1], pots[0]]);
  assert.equal(second.calls.decrypts.length, 0);
  assert.deepEqual(second.calls.kms.map((call) => call.args), [
    [[handle(0x3b3)], encodeWords([8]), PROOF],
    [[handle(0x302), handle(0x303)], encodeWords([24_500_000n, 29_000_000n]), PROOF],
  ]);
  // A pot no stored answer covers is the only one asked of the relayer.
  assert.deepEqual(await after.pots(second.client, second.sdk, [handle(0x304), handle(0x303)]), [{ value: 33_500_000n, verified: true }, pots[1]]);
  assert.deepEqual(second.calls.decrypts, [[handle(0x304)]]);

  // When KMSVerifier no longer accepts what was stored, it is not shown: the relayer is asked afresh.
  w.kms = false;
  const third = scripted(w);
  const doubting = publicValues({ storage });
  assert.equal((await doubting.marker(third.client, third.sdk, handle(0x3b3))).verified, false);
  assert.deepEqual(third.calls.decrypts, [[handle(0x3b3)]]);
});

test("a stored answer that was tampered with or is the wrong shape is ignored", async () => {
  const w = world();
  w.clear.set(handle(0x3b3), 0n).set(handle(0x303), 29_000_000n);
  const key = (h: string) => `soodu:public:${h}`;
  const cases: string[] = [
    "not json",
    JSON.stringify({ handles: [handle(0x3b3)], values: ["9"], proof: 5 }),
    JSON.stringify({ handles: [handle(0x777)], values: ["9"], proof: PROOF }),
    JSON.stringify({ handles: [handle(0x3b3)], values: ["-1"], proof: PROOF }),
    JSON.stringify({ handles: [handle(0x3b3)], values: ["4294967296"], proof: PROOF }),
    JSON.stringify({ handles: [handle(0x3b3), handle(0x303)], values: ["9"], proof: PROOF }),
    // A marker stored together with another handle carries a proof no settle could use.
    JSON.stringify({ handles: [handle(0x3b3), handle(0x303)], values: ["9", "1"], proof: PROOF }),
  ];
  for (const stored of cases) {
    const storage = { getItem: (k: string) => (k === key(handle(0x3b3)) ? stored : null), setItem: () => undefined };
    const { client, sdk, calls } = scripted(w);
    assert.deepEqual(await publicValues({ storage }).marker(client, sdk, handle(0x3b3)), { winningBook: 0, proof: PROOF, verified: true }, stored);
    assert.deepEqual(calls.decrypts, [[handle(0x3b3)]], stored);
  }
  // Storage that throws is the same as no storage.
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
  const { client, sdk } = scripted(w);
  assert.deepEqual(await publicValues({ storage: broken }).pots(client, sdk, [handle(0x303)]), [{ value: 29_000_000n, verified: true }]);
});
