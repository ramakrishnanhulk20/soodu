// How a finished island round is checked in the browser (ARCHITECTURE j9), run against a scripted chain and a
// scripted Zama relayer whose clue rule is made up for the test. Not covered here: the live relayer, Zama's real
// KMSVerifier and the real SharedIsland with its real clue rule; a check of a real round on Sepolia shows those.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { address as ISLAND } from "../../data/abi/SharedIsland.ts";
import { UnknownRoundError } from "./island.ts";
import { IncompleteRoundError, checkRound, winnerByMarkers } from "./islandCheck.ts";
import { type CheckStep, PublicDecryptError, encodeWords } from "./reveal.ts";

const ALICE: Address = "0x00000000000000000000000000000000000000a1";
const BOB: Address = "0x00000000000000000000000000000000000000b2";
const CAROL: Address = "0x00000000000000000000000000000000000000c3";
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const PROOF: Hex = "0x01abcdef";
const OPEN_BLOCK = 1_000n;
const HEAD = 50_000n;
const UNCOUNTED = 7;
const ROUND = 1n;

/** The test's own clue rule, standing in for SharedIsland.clueOf. */
const clueRule = (treasure: number, square: number) => Math.abs(treasure - square) % 6;

type BookPlan = { id: number; player: Address; counted: boolean; published: boolean; late?: boolean };
type Plan = { stage: 1 | 2 | 3 | 4; treasure: number; books: BookPlan[]; digs: { book: number; square: number }[] };
type Log = { address: Address; eventName: string; args: Record<string, unknown>; blockNumber: bigint; logIndex: number; transactionHash: Hex };

/** A round built from a plan by the contract's own rules: who is counted, what each clue is, where the marker goes. */
function world(plan: Plan) {
  let made = 0;
  const handle = (): Hex => `0x${(++made).toString(16).padStart(64, "0")}`;
  const clear = new Map<string, bigint>();
  const logs: Log[] = [];
  const place = () => ({ address: ISLAND as Address, blockNumber: OPEN_BLOCK + 10n * BigInt(logs.length), logIndex: 0, transactionHash: `0x${(logs.length + 1).toString(16).padStart(64, "f")}` as Hex });

  const treasure = handle();
  clear.set(treasure, BigInt(plan.treasure));
  let pot = handle();
  let potValue = 500_000n;
  logs.push({ ...place(), eventName: "RoundOpened", args: { roundId: ROUND, pot } });

  const books = new Map(plan.books.map((book) => [book.id, { ...book, countedHandle: handle(), squares: [] as Hex[], clues: [] as Hex[], markers: [] as Hex[] }]));
  const buy = (book: BookPlan) => {
    pot = handle();
    if (book.counted) potValue += 4_500_000n;
    clear.set(books.get(book.id)!.countedHandle, book.counted ? 1n : 0n);
    logs.push({ ...place(), eventName: "BookBought", args: { roundId: ROUND, bookId: book.id, player: book.player, pot } });
  };
  for (const book of plan.books) if (!book.late) buy(book);

  let marker = 0;
  let roundMarker = handle();
  const markersInOrder: Hex[] = [];
  plan.digs.forEach((dig) => {
    const book = books.get(dig.book)!;
    const wasWon = marker !== 0;
    if (!wasWon && book.counted && dig.square === plan.treasure) marker = book.id;
    const [square, clue] = [handle(), handle()];
    roundMarker = handle();
    clear.set(square, BigInt(dig.square));
    clear.set(clue, BigInt(book.counted ? clueRule(plan.treasure, dig.square) : UNCOUNTED));
    clear.set(roundMarker, BigInt(marker));
    logs.push({ ...place(), eventName: "Dug", args: { roundId: ROUND, bookId: book.id, digIndex: book.squares.length, clue, marker: roundMarker } });
    book.squares.push(square);
    book.clues.push(clue);
    book.markers.push(roundMarker);
    markersInOrder.push(roundMarker);
    // A book bought after the winning dig and before the settle is never counted.
    if (!wasWon && marker !== 0) for (const late of plan.books) if (late.late) buy(late);
  });
  clear.set(pot, potValue);

  const open = plan.stage === 1;
  const round = {
    stage: plan.stage as number,
    winner: open ? ZERO_ADDRESS : (books.get(marker)?.player ?? ZERO_ADDRESS),
    winningBook: open ? 0 : marker,
    books: plan.books.length,
    openBlock: OPEN_BLOCK,
    settleBlock: open ? 0n : OPEN_BLOCK + 10n * BigInt(logs.length),
    payoutPending: false,
    clearTreasure: plan.stage === 4 ? plan.treasure : 0,
    treasure,
    marker: roundMarker,
    pot,
  };
  return { round, books, logs, clear, treasure, pot, potValue, markersInOrder, kms: true as boolean | "revert" | ((handles: readonly Hex[]) => boolean) };
}

function scripted(w: ReturnType<typeof world>) {
  const calls = { blocks: [] as (bigint | undefined)[], reads: [] as string[], windows: 0, decrypts: [] as Hex[][], kms: [] as (readonly unknown[])[] };
  const pad = (list: Hex[]) => [...list, ...Array<Hex>(6 - list.length).fill(`0x${"0".repeat(64)}`)];
  const read = (functionName: string, args: readonly unknown[] = []): unknown => {
    calls.reads.push(functionName);
    const book = w.books.get(args[0] as number);
    switch (functionName) {
      case "roundCount":
        return 1n;
      case "revealDelay":
        return 96n;
      case "roundOf":
        return [w.round.stage, w.round.winner, w.round.winningBook, w.round.books, w.round.openBlock, w.round.settleBlock, w.round.payoutPending, w.round.clearTreasure];
      case "roundHandlesOf":
        return [w.round.treasure, w.round.marker, w.round.pot];
      case "bookOf":
        if (book === undefined) throw new Error("UnknownBook");
        return [book.player, ROUND, book.squares.length, book.published];
      case "bookHandlesOf":
        if (book === undefined) throw new Error("UnknownBook");
        return [book.countedHandle, pad(book.squares), pad(book.clues), pad(book.markers)];
      case "UNCOUNTED_CLUE":
        return UNCOUNTED;
      case "clueOf":
        return clueRule(args[0] as number, args[1] as number);
      default:
        throw new Error(`unscripted read ${functionName}`);
    }
  };
  const client = {
    getBlockNumber: async () => HEAD,
    multicall: async ({ contracts, blockNumber }: { contracts: { functionName: string; args?: readonly unknown[] }[]; blockNumber?: bigint }) => {
      calls.blocks.push(blockNumber);
      return contracts.map((call) => read(call.functionName, call.args));
    },
    getLogs: async ({ address, fromBlock, toBlock }: { address: Address; fromBlock: bigint; toBlock: bigint }) => {
      calls.windows++;
      return w.logs.filter((log) => log.blockNumber >= fromBlock && log.blockNumber <= toBlock && log.address === address);
    },
    simulateContract: async ({ args }: { args: readonly unknown[] }) => {
      calls.kms.push(args);
      if (w.kms === "revert") throw new Error("execution reverted");
      return { result: typeof w.kms === "function" ? w.kms(args[0] as Hex[]) : w.kms };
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

/**
 * Treasure on square 44. Alice's book 1 and Bob's book 2 are counted; Alice digs 10, Bob digs 200, Alice digs 44
 * and wins. Carol's book 3 is bought after that and so is not counted; she digs the treasure square too. Alice and
 * Carol published, Bob did not.
 */
function revealed(stage: 1 | 2 | 3 | 4 = 4): Plan {
  return {
    stage,
    treasure: 44,
    books: [
      { id: 1, player: ALICE, counted: true, published: stage >= 3 },
      { id: 2, player: BOB, counted: true, published: false },
      { id: 3, player: CAROL, counted: false, published: stage >= 3, late: true },
    ],
    digs: [
      { book: 1, square: 10 },
      { book: 2, square: 200 },
      { book: 1, square: 44 },
      { book: 3, square: 44 },
    ],
  };
}

test("a revealed round checks out in one relayer request: the winner, the pot and every published book", async () => {
  const w = world(revealed());
  const { client, sdk, calls } = scripted(w);
  const steps: CheckStep[] = [];
  const check = await checkRound(client, sdk, ROUND, (step) => steps.push(step));

  assert.deepEqual(steps, ["read", "opened", "signed", "rules"]);
  assert.equal(check.fair, true);
  assert.equal(check.winnerFair, true);
  assert.deepEqual(check.treasure, { value: 44, verified: true });
  assert.deepEqual(check.pot, { value: 9_500_000n, verified: true });
  assert.equal(check.winningDig, 2);
  assert.deepEqual(
    check.digs.map((dig) => [dig.bookId, dig.digIndex, dig.marker.value, dig.marker.verified]),
    [
      [1, 0, 0, true],
      [2, 0, 0, true],
      [1, 1, 1, true],
      [3, 0, 1, true],
    ],
  );

  const [alice, bob, carol] = check.books;
  assert.deepEqual([alice!.fair, alice!.counted, alice!.published], [true, { value: true, verified: true }, true]);
  assert.deepEqual(
    alice!.dug.map((dig) => [dig.square.value, dig.clue.value, dig.clueByRule, dig.markerByRule, dig.fair]),
    [
      [10, clueRule(44, 10), clueRule(44, 10), 0, true],
      [44, clueRule(44, 44), clueRule(44, 44), 1, true],
    ],
  );
  assert.deepEqual([bob!.fair, bob!.counted, bob!.dug, bob!.digs, bob!.player, bob!.published], [null, null, [], 1, BOB, false]);
  assert.deepEqual([carol!.fair, carol!.counted], [true, { value: false, verified: true }]);
  assert.deepEqual(
    carol!.dug.map((dig) => [dig.square.value, dig.clue.value, dig.clueByRule, dig.markerByRule, dig.fair]),
    [[44, UNCOUNTED, UNCOUNTED, 1, true]],
  );

  const a = w.books.get(1)!;
  const c = w.books.get(3)!;
  const asked = [w.pot, ...w.markersInOrder, a.countedHandle, ...a.squares, ...a.clues, c.countedHandle, ...c.squares, ...c.clues];
  assert.deepEqual(calls.decrypts, [asked]);
  // KMSVerifier is asked about exactly the handles of the request and the values this page encodes from them.
  assert.deepEqual(calls.kms, [[asked, encodeWords(asked.map((h) => w.clear.get(h)!)), PROOF]]);
  // Every storage read, the rules included, is made at the one block the round was read at.
  assert.ok(calls.blocks.every((block) => block === HEAD));
  assert.equal(check.log?.complete, true);
});

test("an open round asks for nothing: no events are read and the relayer is not asked", async () => {
  const { client, sdk, calls } = scripted(world(revealed(1)));
  const steps: CheckStep[] = [];
  const check = await checkRound(client, sdk, ROUND, (step) => steps.push(step));
  assert.deepEqual([check.chain.stage, check.log, check.treasure, check.pot, check.digs, check.winningDig, check.winnerFair, check.books, check.fair], [1, null, null, null, [], null, null, [], null]);
  assert.deepEqual([calls.windows, calls.decrypts.length, calls.kms.length], [0, 0, 0]);
  assert.deepEqual(steps, ["read"]);
});

test("a won round whose treasure is still sealed shows the winner and the pot, and gives no verdict yet", async () => {
  const w = world(revealed(2));
  const { client, sdk, calls } = scripted(w);
  const check = await checkRound(client, sdk, ROUND);
  assert.deepEqual([check.winnerFair, check.treasure, check.fair], [true, null, null]);
  assert.deepEqual(check.pot, { value: 9_500_000n, verified: true });
  assert.deepEqual(calls.decrypts, [[w.pot, ...w.markersInOrder]]);
  assert.deepEqual(
    check.books.map((book) => [book.bookId, book.fair, book.digs]),
    [
      [1, null, 2],
      [2, null, 1],
      [3, null, 1],
    ],
  );
  assert.ok(!calls.reads.includes("clueOf"));
});

test("while the reveal waits to be confirmed, the treasure is opened in the same request and stands on Zama's signatures", async () => {
  const w = world(revealed(3));
  const { client, sdk, calls } = scripted(w);
  const check = await checkRound(client, sdk, ROUND);
  assert.deepEqual([check.treasure, check.fair], [{ value: 44, verified: true }, true]);
  assert.equal(calls.decrypts.length, 1);
  assert.deepEqual(calls.decrypts[0]!.slice(0, 2), [w.pot, w.treasure]);

  const refused = world(revealed(3));
  refused.kms = false;
  const unverified = await checkRound(scripted(refused).client, scripted(refused).sdk, ROUND);
  assert.deepEqual([unverified.treasure, unverified.fair, unverified.winnerFair], [{ value: 44, verified: false }, false, false]);
});

test("values Zama's key holders did not sign are shown as unverified and are never fair, whether KMSVerifier says no or reverts", async () => {
  for (const answer of [false, "revert"] as const) {
    const w = world(revealed());
    w.kms = answer;
    const { client, sdk } = scripted(w);
    const check = await checkRound(client, sdk, ROUND);
    assert.deepEqual([check.fair, check.winnerFair, check.pot?.verified], [false, false, false]);
    assert.ok(check.digs.every((dig) => !dig.marker.verified));
    // The stored treasure needs no signature here: only a transaction whose own check passed could store it.
    assert.deepEqual(check.treasure, { value: 44, verified: true });
    assert.deepEqual(
      check.books.map((book) => book.fair),
      [false, null, false],
    );
  }
});

test("the winner must be named by the markers: the first that is not 0 names its own book and the stored one, and none after it differs", () => {
  const digs = [
    { bookId: 1, marker: 0 },
    { bookId: 2, marker: 0 },
    { bookId: 1, marker: 1 },
    { bookId: 3, marker: 1 },
  ];
  assert.deepEqual(winnerByMarkers(digs, 1), { winningDig: 2, fair: true });
  assert.deepEqual(winnerByMarkers(digs, 2), { winningDig: 2, fair: false });
  assert.deepEqual(winnerByMarkers([digs[0]!, digs[1]!, { bookId: 1, marker: 2 }], 2), { winningDig: 2, fair: false });
  assert.deepEqual(winnerByMarkers([...digs, { bookId: 2, marker: 2 }], 1), { winningDig: 2, fair: false });
  assert.deepEqual(winnerByMarkers([...digs, { bookId: 2, marker: 0 }], 1), { winningDig: 2, fair: false });
  assert.deepEqual(winnerByMarkers(digs.slice(0, 2), 1), { winningDig: null, fair: false });
  assert.deepEqual(winnerByMarkers([], 0), { winningDig: null, fair: false });
});

test("a stored winner who is not the winning book's player is not fair", async () => {
  const w = world(revealed());
  w.round.winner = CAROL;
  const { client, sdk } = scripted(w);
  const check = await checkRound(client, sdk, ROUND);
  assert.deepEqual([check.winnerFair, check.fair], [false, false]);
});

test("a published book must follow the contract's rules: its clues, and the marker after each of its digs", async () => {
  const wrongClue = world(revealed());
  wrongClue.clear.set(wrongClue.books.get(1)!.clues[0]!, BigInt((clueRule(44, 10) + 1) % 6));
  let check = await checkRound(scripted(wrongClue).client, scripted(wrongClue).sdk, ROUND);
  assert.deepEqual([check.books[0]!.fair, check.books[0]!.dug[0]!.fair, check.books[0]!.dug[1]!.fair, check.winnerFair, check.fair], [false, false, true, true, false]);

  const cluedUncounted = world(revealed());
  cluedUncounted.clear.set(cluedUncounted.books.get(3)!.clues[0]!, 0n);
  check = await checkRound(scripted(cluedUncounted).client, scripted(cluedUncounted).sdk, ROUND);
  assert.deepEqual([check.books[2]!.fair, check.books[2]!.dug[0]!.clueByRule, check.fair], [false, UNCOUNTED, false]);

  // Alice, counted, dug the treasure first, yet the markers say Bob's later dig won it. The markers agree with each
  // other and with storage, so only Alice's published square shows the round did not follow the rule.
  const passedOver = world({
    stage: 4,
    treasure: 44,
    books: [
      { id: 1, player: ALICE, counted: true, published: true },
      { id: 2, player: BOB, counted: true, published: false },
    ],
    digs: [
      { book: 1, square: 44 },
      { book: 2, square: 44 },
    ],
  });
  passedOver.clear.set(passedOver.markersInOrder[0]!, 0n);
  passedOver.clear.set(passedOver.markersInOrder[1]!, 2n);
  passedOver.round.winningBook = 2;
  passedOver.round.winner = BOB;
  check = await checkRound(scripted(passedOver).client, scripted(passedOver).sdk, ROUND);
  assert.deepEqual([check.winnerFair, check.books[0]!.dug[0]!.markerByRule, check.books[0]!.fair, check.fair], [true, 1, false, false]);
});

test("a value the relayer returns outside its kind's range is refused before anything is shown", async () => {
  const bigMarker = world(revealed());
  bigMarker.clear.set(bigMarker.markersInOrder[0]!, 2n ** 32n);
  await assert.rejects(checkRound(scripted(bigMarker).client, scripted(bigMarker).sdk, ROUND), PublicDecryptError);

  const oddFlag = world(revealed());
  oddFlag.clear.set(oddFlag.books.get(1)!.countedHandle, 2n);
  await assert.rejects(checkRound(scripted(oddFlag).client, scripted(oddFlag).sdk, ROUND), PublicDecryptError);

  const offGrid = world(revealed());
  offGrid.clear.set(offGrid.books.get(1)!.squares[0]!, 256n);
  await assert.rejects(checkRound(scripted(offGrid).client, scripted(offGrid).sdk, ROUND), PublicDecryptError);
});

test("a long round is cut into requests of at most 2,048 cleartext bits, and each request stands on its own signatures", async () => {
  // Twelve counted books of six digs: 72 markers. The pot and 62 markers fill the first request to the bit.
  const plan: Plan = {
    stage: 2,
    treasure: 44,
    books: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, player: i % 2 === 0 ? ALICE : BOB, counted: true, published: false })),
    digs: Array.from({ length: 72 }, (_, i) => ({ book: (i % 12) + 1, square: i === 71 ? 44 : 100 + (i % 100) })),
  };
  const w = world(plan);
  const { client, sdk, calls } = scripted(w);
  const check = await checkRound(client, sdk, ROUND);
  assert.deepEqual(
    calls.decrypts.map((handles) => handles.length),
    [63, 10],
  );
  assert.deepEqual([check.winningDig, check.winnerFair, check.chain.winningBook], [71, true, 12]);

  const half = world(plan);
  half.kms = (handles) => handles.length === 63;
  const partly = await checkRound(scripted(half).client, scripted(half).sdk, ROUND);
  assert.deepEqual([partly.pot?.verified, partly.digs[0]!.marker.verified, partly.digs[71]!.marker.verified, partly.winnerFair], [true, true, false, false]);
});

test("a round whose events do not account for every stored dig gets no verdict, and the relayer is not asked", async () => {
  const w = world(revealed());
  w.logs.splice(
    w.logs.findIndex((log) => log.eventName === "Dug"),
    1,
  );
  const { client, sdk, calls } = scripted(w);
  await assert.rejects(checkRound(client, sdk, ROUND), IncompleteRoundError);
  assert.equal(calls.decrypts.length, 0);
});

test("a round the island does not hold is refused", async () => {
  const { client, sdk } = scripted(world(revealed()));
  await assert.rejects(checkRound(client, sdk, 2n), UnknownRoundError);
  await assert.rejects(checkRound(client, sdk, 0n), UnknownRoundError);
});

test("a check run again asks Zama only for what is new: verified values are kept, unverified ones are asked for again", async () => {
  const w = world(revealed());
  const { client, sdk, calls } = scripted(w);
  const known = new Map();
  w.books.get(1)!.published = false;
  const first = await checkRound(client, sdk, ROUND, undefined, known);
  assert.deepEqual([first.fair, first.books[0]!.fair], [true, null]);
  assert.equal(calls.decrypts.length, 1);

  // Alice publishes book 1: only her flag, squares and clues are new.
  w.books.get(1)!.published = true;
  const steps: CheckStep[] = [];
  const second = await checkRound(client, sdk, ROUND, (step) => steps.push(step), known);
  const a = w.books.get(1)!;
  assert.deepEqual(calls.decrypts[1], [a.countedHandle, ...a.squares, ...a.clues]);
  assert.deepEqual([second.fair, second.books[0]!.fair, second.pot, second.winnerFair], [true, true, { value: 9_500_000n, verified: true }, true]);

  // Nothing new: no relayer request at all, and every step is still reported.
  steps.length = 0;
  const third = await checkRound(client, sdk, ROUND, (step) => steps.push(step), known);
  assert.equal(calls.decrypts.length, 2);
  assert.deepEqual([third.fair, steps], [true, ["read", "opened", "signed", "rules"]]);

  const refused = world(revealed());
  refused.kms = false;
  const again = scripted(refused);
  const kept = new Map();
  await checkRound(again.client, again.sdk, ROUND, undefined, kept);
  assert.equal(kept.size, 0);
  refused.kms = true;
  const recovered = await checkRound(again.client, again.sdk, ROUND, undefined, kept);
  assert.deepEqual([again.calls.decrypts.length, recovered.fair], [2, true]);
});
