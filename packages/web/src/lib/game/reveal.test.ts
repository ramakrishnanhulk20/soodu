// The verify page's rules, run against a scripted chain and a scripted Zama relayer.
// Not covered here: the live relayer, Zama's real KMSVerifier and SoloHunt's real clueOf and prizeForDig, or the
// sends in actions.ts; real checks run from a browser prove those on Sepolia. The fixture's clue rule below stands in for
// SoloHunt.clueOf only so the scripted hunts have honest clues to check.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ZamaSDK } from "@zama-fhe/sdk";
import { type Hex, type PublicClient, concatHex, encodeAbiParameters, numberToHex } from "viem";
import { deployBlock as GAME_DEPLOY_BLOCK, address as SOLO_HUNT_ADDRESS } from "../../data/abi/SoloHunt.ts";
import { checkHunt, encodeWords, parseHuntId, readHunt } from "./reveal.ts";

const PLAYER = "0x00000000000000000000000000000000000000aa";
const OTHER_CONTRACT = "0x00000000000000000000000000000000000000bb";
const HEAD = GAME_DEPLOY_BLOCK + 20_000n;
const START = GAME_DEPLOY_BLOCK + 6_000n;
const FINISH = GAME_DEPLOY_BLOCK + 12_500n;
const PRIZES = [100_000_000n, 25_000_000n, 10_000_000n, 6_000_000n, 3_000_000n, 1_000_000n] as const;
const PROOF: Hex = "0x01abcdef";
const RELAYER_WORDS: Hex = "0xdeadbeef";
const handle = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const TREASURE = handle(1);
const PAID = handle(2);
const WINNINGS = handle(3);
const squareHandle = (i: number) => handle(0x10 + i);
const clueHandle = (i: number) => handle(0x20 + i);
const ZERO = handle(0);

function fixtureClue(treasure: number, square: number): number {
  const distance = Math.abs((treasure % 16) - (square % 16)) + Math.abs(Math.floor(treasure / 16) - Math.floor(square / 16));
  if (distance === 0) return 5;
  if (distance === 1) return 4;
  if (distance <= 3) return 3;
  if (distance <= 6) return 2;
  if (distance <= 10) return 1;
  return 0;
}

type Fixture = {
  stage: 1 | 2 | 3 | 4;
  published: boolean;
  paid: boolean;
  treasure: number;
  squares: number[];
  clues?: number[];
  winnings?: bigint;
  kms?: boolean | "revert";
  logs?: { address: string; digIndex: number; clue: Hex; hash: Hex; block: bigint }[];
};

function scripted(f: Fixture) {
  const digs = f.squares.length;
  const clues = f.clues ?? f.squares.map((square) => (f.paid ? fixtureClue(f.treasure, square) : 7));
  const firstHit = f.squares.indexOf(f.treasure);
  const winnings = f.winnings ?? (f.paid && firstHit >= 0 ? PRIZES[firstHit]! : 0n);
  const calls = {
    blocks: [] as (bigint | undefined)[],
    decrypts: [] as Hex[][],
    kms: [] as { address: string; args: readonly unknown[] }[],
    windows: [] as { from: bigint; to: bigint }[],
  };
  const pad = (list: Hex[]) => [...list, ...Array<Hex>(6 - list.length).fill(ZERO)];
  const client = {
    getBlockNumber: async () => HEAD,
    readContract: async ({ functionName, args, blockNumber }: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
      calls.blocks.push(blockNumber);
      switch (functionName) {
        case "huntCount":
          return 30n;
        case "revealDelay":
          return 96n;
        case "UNPAID_CLUE":
          return 7;
        case "huntOf":
          return [PLAYER, f.stage, digs, START, f.stage === 1 ? 0n : FINISH, false, f.published, f.stage === 4 ? f.treasure : 0];
        case "handlesOf":
          return [TREASURE, PAID, WINNINGS, pad(f.squares.map((_, i) => squareHandle(i))), pad(clues.map((_, i) => clueHandle(i)))];
        case "clueOf":
          return fixtureClue(Number(args![0]), Number(args![1]));
        case "prizeForDig":
          return PRIZES[Number(args![0])]!;
      }
      throw new Error(`unscripted read ${functionName}`);
    },
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      calls.windows.push({ from: fromBlock, to: toBlock });
      return (f.logs ?? [])
        .filter((log) => log.block >= fromBlock && log.block <= toBlock)
        .map((log) => ({ address: log.address, args: { huntId: 5n, digIndex: log.digIndex, clue: log.clue }, transactionHash: log.hash, blockNumber: log.block }));
    },
    simulateContract: async ({ address, args }: { address: string; args: readonly unknown[] }) => {
      calls.kms.push({ address, args });
      if (f.kms === "revert") throw new Error("KMSInvalidSigner");
      return { result: f.kms ?? true };
    },
  } as unknown as PublicClient;
  const clear: Record<string, unknown> = { [TREASURE]: f.treasure, [PAID]: f.paid, [WINNINGS]: winnings };
  f.squares.forEach((square, i) => (clear[squareHandle(i)] = square));
  clues.forEach((clue, i) => (clear[clueHandle(i)] = clue));
  const sdk = {
    decryption: {
      decryptPublicValues: async (handles: Hex[]) => {
        calls.decrypts.push(handles);
        return { clearValues: Object.fromEntries(handles.map((h) => [h, clear[h]])), decryptionProof: PROOF, abiEncodedClearValues: RELAYER_WORDS };
      },
    },
  } as unknown as ZamaSDK;
  return { client, sdk, calls, clues, winnings };
}

const word = (n: bigint) => numberToHex(n, { size: 32 });

test("parseHuntId accepts only a whole decimal number from 1 to huntCount", () => {
  assert.equal(parseHuntId("1", 22n), 1n);
  assert.equal(parseHuntId("8", 22n), 8n);
  assert.equal(parseHuntId("22", 22n), 22n);
  for (const refused of [null, "", "0", "23", "99999", "abc", "1e3", "-1", "+8", "007", " 8", "8 ", "8.0", "0x8", "８", "1".repeat(100)]) {
    assert.equal(parseHuntId(refused, 22n), null, `refused ${JSON.stringify(refused)}`);
  }
  assert.equal(parseHuntId("1", 0n), null);
});

test("encodeWords writes one uint256 word per value, paid as 1 or 0", () => {
  assert.equal(encodeWords([17, 5n, true, false]), concatHex([word(17n), word(5n), word(1n), word(0n)]));
  assert.equal(encodeWords([255, 1_000_000n]), encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [255n, 1_000_000n]));
});

test("a published hunt opens treasure, squares, clues, paid, winnings in that order and checks the site's own words", async () => {
  const s = scripted({ stage: 4, published: true, paid: true, treasure: 17, squares: [16, 33, 17] });
  const check = await checkHunt(s.client, s.sdk, 5n);
  const list = [TREASURE, squareHandle(0), squareHandle(1), squareHandle(2), clueHandle(0), clueHandle(1), clueHandle(2), PAID, WINNINGS];
  assert.deepEqual(s.calls.decrypts, [list]);
  assert.equal(s.calls.kms.length, 1);
  const [handles, words, proof] = s.calls.kms[0]!.args;
  assert.deepEqual(handles, list);
  assert.equal(words, encodeWords([17, 16, 33, 17, ...s.clues, true, PRIZES[2]]));
  assert.notEqual(words, RELAYER_WORDS);
  assert.equal(proof, PROOF);
  assert.equal(check.chain.readAt, HEAD);
  assert.ok(s.calls.blocks.every((block) => block === HEAD), "every read pinned to readAt");
  assert.deepEqual(check.chain.handles.squares, [squareHandle(0), squareHandle(1), squareHandle(2)]);
  assert.deepEqual(check.treasure, { value: 17, verified: true });
  assert.deepEqual(check.digs.map((d) => [d.square.value, d.clue.value, d.clueByRule, d.fair]), [
    [16, 4, 4, true],
    [33, 4, 4, true],
    [17, 5, 5, true],
  ]);
  assert.deepEqual(check.paid, { value: true, verified: true });
  assert.deepEqual(check.winnings, { value: PRIZES[2], verified: true });
  assert.equal(check.winningsByRule, PRIZES[2]);
  assert.equal(check.fair, true);
});

test("winningsByRule: a hit on dig 1, a hit on dig 6, no hit, and an unpaid hunt", async () => {
  const cases = [
    { name: "hit on dig 1, padded with the hit square", paid: true, squares: [17, 17, 17, 17, 17, 17], expected: PRIZES[0] },
    { name: "hit on dig 6", paid: true, squares: [0, 1, 2, 3, 4, 17], expected: PRIZES[5] },
    { name: "no hit", paid: true, squares: [0, 1, 2, 3, 4, 5], expected: 0n },
    { name: "unpaid, even on the treasure", paid: false, squares: [17, 17, 17, 17, 17, 17], expected: 0n },
  ];
  for (const c of cases) {
    const s = scripted({ stage: 4, published: true, paid: c.paid, treasure: 17, squares: c.squares });
    const check = await checkHunt(s.client, s.sdk, 5n);
    assert.equal(check.winningsByRule, c.expected, c.name);
    assert.equal(check.winnings?.value, c.expected, c.name);
    assert.equal(check.fair, true, c.name);
    if (!c.paid) assert.ok(check.digs.every((d) => d.clueByRule === 7 && d.clue.value === 7 && d.fair), c.name);
  }
});

test("a clue off the rule or winnings off the prize table make the hunt unfair", async () => {
  const wrongClue = scripted({ stage: 4, published: true, paid: true, treasure: 17, squares: [0, 17], clues: [1, 5] });
  const clueCheck = await checkHunt(wrongClue.client, wrongClue.sdk, 5n);
  assert.deepEqual(clueCheck.digs.map((d) => d.fair), [false, true]);
  assert.equal(clueCheck.fair, false);

  const wrongPrize = scripted({ stage: 4, published: true, paid: true, treasure: 17, squares: [0, 1, 2, 3, 4, 17], winnings: PRIZES[1] });
  const prizeCheck = await checkHunt(wrongPrize.client, wrongPrize.sdk, 5n);
  assert.equal(prizeCheck.winningsByRule, PRIZES[5]);
  assert.ok(prizeCheck.digs.every((d) => d.fair));
  assert.equal(prizeCheck.fair, false);
});

test("a false or failed KMS answer leaves every value unverified and fair false, and never throws", async () => {
  for (const kms of [false, "revert"] as const) {
    const s = scripted({ stage: 4, published: true, paid: true, treasure: 17, squares: [16, 17], kms });
    const check = await checkHunt(s.client, s.sdk, 5n);
    assert.equal(check.treasure?.verified, false, `${kms}: treasure`);
    assert.ok(check.digs.every((d) => !d.square.verified && !d.clue.verified), `${kms}: digs`);
    assert.equal(check.paid?.verified, false, `${kms}: paid`);
    assert.equal(check.winnings?.verified, false, `${kms}: winnings`);
    assert.equal(check.fair, false, `${kms}: fair`);
  }
  const unpublished = scripted({ stage: 3, published: false, paid: true, treasure: 17, squares: [16], kms: false });
  const check = await checkHunt(unpublished.client, unpublished.sdk, 5n);
  assert.deepEqual(check.treasure, { value: 17, verified: false });
  assert.equal(check.fair, null);
});

test("before publishing only the treasure is public, and only once the reveal began", async () => {
  const live = scripted({ stage: 1, published: false, paid: true, treasure: 17, squares: [16] });
  const liveCheck = await checkHunt(live.client, live.sdk, 5n);
  assert.equal(liveCheck.treasure, null);
  assert.equal(liveCheck.chain.revealAt, null);

  const finished = scripted({ stage: 2, published: false, paid: true, treasure: 17, squares: [16, 33] });
  const finishedCheck = await checkHunt(finished.client, finished.sdk, 5n);
  assert.equal(finishedCheck.treasure, null);
  assert.equal(finishedCheck.chain.revealAt, FINISH + 96n);
  assert.equal(finishedCheck.chain.clearTreasure, null);
  assert.deepEqual(finishedCheck.digs, []);
  assert.equal(finishedCheck.fair, null);
  assert.equal(finished.calls.decrypts.length + finished.calls.kms.length + live.calls.decrypts.length, 0);

  const requested = scripted({ stage: 3, published: false, paid: true, treasure: 17, squares: [16] });
  const requestedCheck = await checkHunt(requested.client, requested.sdk, 5n);
  assert.deepEqual(requested.calls.decrypts, [[TREASURE]]);
  assert.deepEqual(requested.calls.kms[0]!.args, [[TREASURE], encodeWords([17]), PROOF]);
  assert.deepEqual(requestedCheck.treasure, { value: 17, verified: true });
  assert.deepEqual([requestedCheck.digs, requestedCheck.paid, requestedCheck.winnings, requestedCheck.fair], [[], null, null, null]);

  const revealed = scripted({ stage: 4, published: false, paid: true, treasure: 17, squares: [16] });
  const revealedCheck = await checkHunt(revealed.client, revealed.sdk, 5n);
  assert.deepEqual(revealedCheck.treasure, { value: 17, verified: true });
  assert.equal(revealed.calls.decrypts.length + revealed.calls.kms.length, 0);
});

test("Dug logs count only from the game's address with the stored clue, read from the hunt's start to its finish in windows of at most 5,000 blocks", async () => {
  const good = { address: SOLO_HUNT_ADDRESS, digIndex: 0, clue: clueHandle(0), hash: handle(0xa0), block: GAME_DEPLOY_BLOCK + 7_000n };
  const forged = { address: OTHER_CONTRACT, digIndex: 1, clue: clueHandle(1), hash: handle(0xa1), block: GAME_DEPLOY_BLOCK + 7_001n };
  const stale = { address: SOLO_HUNT_ADDRESS, digIndex: 1, clue: handle(0x99), hash: handle(0xa2), block: GAME_DEPLOY_BLOCK + 7_002n };
  const s = scripted({ stage: 4, published: true, paid: true, treasure: 17, squares: [16, 17], logs: [good, forged, stale] });
  const check = await checkHunt(s.client, s.sdk, 5n);
  assert.deepEqual(check.chain.dugTxs, [{ digIndex: 0, hash: good.hash, block: good.block }]);
  assert.deepEqual(check.digs.map((d) => d.tx), [good.hash, null]);
  assert.equal(s.calls.windows[0]!.from, START);
  assert.equal(s.calls.windows.at(-1)!.to, FINISH);
  assert.ok(s.calls.windows.length >= 2, "the hunt's blocks cross a window boundary");
  s.calls.windows.forEach((w, i) => {
    assert.ok(w.to - w.from + 1n <= 5_000n, `window ${i} is ${w.to - w.from + 1n} blocks`);
    if (i > 0) assert.equal(w.from, s.calls.windows[i - 1]!.to + 1n);
  });
});

test("a check reports each step only after it finishes, in order", async () => {
  const published = scripted({ stage: 4, published: true, paid: true, treasure: 17, squares: [16, 17] });
  const steps: string[] = [];
  await checkHunt(published.client, published.sdk, 5n, (step) => steps.push(step));
  assert.deepEqual(steps, ["read", "opened", "signed", "rules"]);
  const revealedOnly = scripted({ stage: 4, published: false, paid: true, treasure: 17, squares: [16] });
  const fewer: string[] = [];
  await checkHunt(revealedOnly.client, revealedOnly.sdk, 5n, (step) => fewer.push(step));
  assert.deepEqual(fewer, ["read"]);
});

test("readHunt refuses a hunt id outside 1 to huntCount", async () => {
  const s = scripted({ stage: 4, published: true, paid: true, treasure: 17, squares: [16] });
  await assert.rejects(readHunt(s.client, 0n));
  await assert.rejects(readHunt(s.client, 31n));
  assert.equal((await readHunt(s.client, 30n)).stage, 4);
});
