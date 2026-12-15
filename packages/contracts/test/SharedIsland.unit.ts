// Does NOT cover: Sepolia, Zama's real cUSDT, relayer or key holders; compute limits other than the mock's per-transaction meter refusing the payment at settle (the depth limit, a block cap, Sepolia's real meter); gas cost or the public shape of a transaction (the Foundry differential suite); random interleavings and the conservation invariant over long runs (the Foundry suite); reorgs; ordering inside one block.
import { expect } from "chai";
import { network } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type { HookCaller, IslandProbe, SharedIsland, TestCusdt, TestCusdtBlocking, TestUSDT } from "../types/ethers-contracts/index.js";

const { ethers, fhevm } = await network.create();

const REVEAL_DELAY = 96;
const CUSDT = 1_000_000n;
const FEE = 5n * CUSDT;
const POT_SHARE = 4_500_000n;
const NEXT_SHARE = 500_000n;
const OUTFIT = 100n * CUSDT;
const MAX_SPONSOR_PER_CALL = 100_000n * CUSDT;
const UNCOUNTED_CLUE = 7;
const STAGE = { None: 0n, Open: 1n, Won: 2n, RevealRequested: 3n, Revealed: 4n };
/** A fixed gas limit skips the estimate, so a failing transaction is still mined, in the very next block. */
const NEXT_BLOCK = { gasLimit: 6_000_000 };
const UNKNOWN = 999n;

type Handle = `0x${string}`;
type Signer = HardhatEthersSigner;
type Log = { address: string; topics: readonly string[]; data: string };
type Receipt = { blockNumber: number; logs: readonly Log[] };
type Stack = {
  usdt: TestUSDT;
  cusdt: TestCusdt;
  island: SharedIsland;
  usdtAddress: string;
  cusdtAddress: string;
  islandAddress: string;
};
type HookStack = { usdt: TestUSDT; hook: HookCaller; island: SharedIsland; islandAddress: string };
type Party = { name: string; address: string };
type Dig = { clue: Handle; marker: Handle; index: bigint; receipt: Receipt };

async function mined(pending: Promise<{ wait(): Promise<Receipt | null> }>): Promise<Receipt> {
  const receipt = await (await pending).wait();
  if (receipt === null) throw new Error("transaction was not mined");
  return receipt;
}

/** Resolves to the error a promise fails with, and fails the test if it does not fail. */
async function refusal(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal, but the call succeeded");
}

async function deployStack(owner: Signer, blocking?: TestCusdtBlocking): Promise<Stack> {
  const cusdt = blocking
    ? await ethers.getContractAt("TestCusdt", await blocking.getAddress())
    : await ethers.deployContract("TestCusdt", [await (await ethers.deployContract("TestUSDT")).getAddress()]);
  const usdt = await ethers.getContractAt("TestUSDT", await cusdt.underlying());
  const island = await ethers.deployContract("SharedIsland", [cusdt, usdt, REVEAL_DELAY, owner.address]);
  return {
    usdt,
    cusdt,
    island,
    usdtAddress: await usdt.getAddress(),
    cusdtAddress: await cusdt.getAddress(),
    islandAddress: await island.getAddress(),
  };
}

/** Gives `to` test cUSDT the way a wallet gets it: `funder` mints the plain token and wraps it for `to`. */
async function outfit(s: Stack, funder: Signer, to: string, amount = OUTFIT): Promise<void> {
  await mined(s.usdt.mint(funder.address, amount));
  await mined(s.usdt.connect(funder).approve(s.cusdtAddress, amount));
  await mined(s.cusdt.connect(funder).wrap(to, amount));
}

/** A stack with round 1 open and 100 cUSDT in each player's wallet. */
async function openStack(owner: Signer, players: Signer[], blocking?: TestCusdtBlocking): Promise<Stack> {
  const s = await deployStack(owner, blocking);
  await mined(s.island.openRound());
  for (const player of players) await outfit(s, player, player.address);
  return s;
}

async function deployBlocking(): Promise<TestCusdtBlocking> {
  return ethers.deployContract("TestCusdtBlocking", [await (await ethers.deployContract("TestUSDT")).getAddress()]);
}

/** An island paid in HookCaller, a token that calls the hook with whatever it is told, with round 1 open. */
async function deployHookStack(owner: Signer, open = true): Promise<HookStack> {
  const usdt = await ethers.deployContract("TestUSDT");
  const hook = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 6, 1]);
  const island = await ethers.deployContract("SharedIsland", [hook, usdt, REVEAL_DELAY, owner.address]);
  if (open) await mined(island.openRound());
  return { usdt, hook, island, islandAddress: await island.getAddress() };
}

function callHook(h: HookStack, operator: string, from: string, amount = FEE, data = "0x") {
  return h.hook.callHook(h.islandAddress, operator, from, amount, data);
}

type TraceStep = { op: string; stack: string[]; memory?: string[] };

/**
 * Every reason HookCaller logged in ReentryReverted during a mined transaction. HookCaller reverts right
 * after logging, which drops the event from the receipt, so it is read from the opcode trace instead.
 */
async function reentryReasons(h: HookStack, txHash: string): Promise<string[]> {
  const trace = (await ethers.provider.send("debug_traceTransaction", [txHash, { enableMemory: true }])) as { structLogs: TraceStep[] };
  const event = h.hook.interface.getEvent("ReentryReverted");
  const reasons: string[] = [];
  for (const step of trace.structLogs) {
    if (step.op !== "LOG1") continue;
    const [offset, size, topic] = step.stack.slice(-3).reverse().map(BigInt);
    if (topic !== BigInt(event.topicHash)) continue;
    const data = ethers.dataSlice(ethers.concat(step.memory ?? []), Number(offset), Number(offset! + size!));
    reasons.push(h.hook.interface.decodeEventLog(event, data, [event.topicHash]).reason as string);
  }
  return reasons;
}

/** The hash of the one transaction in the latest block. */
async function latestTransaction(): Promise<string> {
  const block = await ethers.provider.getBlock("latest");
  expect(block?.transactions.length).to.equal(1);
  return block!.transactions[0]!;
}

/** The player's cUSDT balance, opened the way the player opens it. Never held means zero. */
async function balanceOf(s: Stack, player: Signer): Promise<bigint> {
  const handle = (await s.cusdt.confidentialBalanceOf(player.address)) as Handle;
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: s.cusdtAddress, userAddress: player.address });
}

/** Any account's cUSDT balance, read from the mock's cleartext store. Never held means zero. */
async function heldBy(s: Stack, account: string): Promise<bigint> {
  const handle = (await s.cusdt.confidentialBalanceOf(account)) as Handle;
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.cleartextDb.readUint64({ euint64: handle });
}

async function sendFee(s: Stack, player: Signer, amount: bigint) {
  const input = await fhevm.helpers.encryptUint64({ value: amount, contractAddress: s.cusdtAddress, userAddress: player.address });
  return s.cusdt
    .connect(player)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](s.islandAddress, input.externalEuint64, input.inputProof, "0x");
}

/** Buys a book and returns its id. */
async function enter(s: Stack, player: Signer, amount = FEE): Promise<bigint> {
  const bookId = (await s.island.bookCount()) + 1n;
  const receipt = await mined(sendFee(s, player, amount));
  const bought = islandEvents(s, receipt, "BookBought");
  expect(bought.length).to.equal(1);
  expect([bought[0]!.args.roundId, bought[0]!.args.bookId, bought[0]!.args.player]).to.deep.equal([
    await s.island.openRoundId(),
    bookId,
    player.address,
  ]);
  return bookId;
}

async function digInput(s: Stack, player: Signer, square: number) {
  return fhevm.helpers.encryptUint8({ value: square, contractAddress: s.islandAddress, userAddress: player.address });
}

function islandEvents(s: { island: SharedIsland; islandAddress: string }, receipt: Receipt, name: string) {
  return receipt.logs
    .filter((log) => log.address === s.islandAddress)
    .map((log) => s.island.interface.parseLog(log))
    .filter((event) => event?.name === name);
}

async function dig(s: Stack, player: Signer, bookId: bigint, square: number): Promise<Dig> {
  const input = await digInput(s, player, square);
  const receipt = await mined(s.island.connect(player).dig(bookId, input.externalEuint8, input.inputProof));
  const dug = islandEvents(s, receipt, "Dug");
  expect(dug.length).to.equal(1);
  expect(dug[0]!.args.bookId).to.equal(bookId);
  return { clue: dug[0]!.args.clue as Handle, marker: dug[0]!.args.marker as Handle, index: dug[0]!.args.digIndex as bigint, receipt };
}

async function openClue(s: Stack, player: Signer, clue: Handle): Promise<number> {
  return fhevm.helpers.decryptUint8({ euint8: clue, contractAddress: s.islandAddress, userAddress: player.address });
}

async function treasureOf(s: Stack, roundId: bigint): Promise<number> {
  return fhevm.cleartextDb.readUint8({ euint8: (await s.island.roundHandlesOf(roundId)).treasure as Handle });
}

/** Flipping every bit lands on the mirrored square, at least 2 steps away, so it is never the treasure. */
function missOf(treasure: number): number {
  return treasure ^ 0xff;
}

async function potOf(s: Stack, roundId: bigint): Promise<bigint> {
  return fhevm.cleartextDb.readUint64({ euint64: (await s.island.roundHandlesOf(roundId)).pot as Handle });
}

async function nextPotOf(s: Stack): Promise<bigint> {
  const handle = (await s.island.nextPotHandle()) as Handle;
  return handle === ethers.ZeroHash ? 0n : fhevm.cleartextDb.readUint64({ euint64: handle });
}

async function markerOf(handle: Handle): Promise<bigint> {
  return BigInt(await fhevm.cleartextDb.readUint32({ euint32: handle }));
}

/** A marker opened the way anyone opens it: its public value and the key holders' proof. */
async function markerProof(handle: Handle): Promise<{ value: bigint; proof: string }> {
  const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint32WithSignatures({ euint32: handle });
  return { value: BigInt(clearValue), proof: checkSignaturesArgs.decryptionProof };
}

/** Digs the treasure with a counted book and returns the dig and the proof that settles the round. */
async function win(s: Stack, player: Signer, bookId: bigint): Promise<{ dug: Dig; value: bigint; proof: string }> {
  const dug = await dig(s, player, bookId, await treasureOf(s, await s.island.openRoundId()));
  const { value, proof } = await markerProof(dug.marker);
  expect(value).to.equal(bookId);
  return { dug, value, proof };
}

/** Mines empty blocks until the latest block is `target`. */
async function mineTo(target: number): Promise<void> {
  const latest = await ethers.provider.getBlockNumber();
  if (target <= latest) throw new Error(`already at block ${latest}, cannot mine to ${target}`);
  await ethers.provider.send("hardhat_mine", [`0x${(target - latest).toString(16)}`]);
  expect(await ethers.provider.getBlockNumber()).to.equal(target);
}

/** Waits out the reveal delay of a settled round, requests the reveal and returns the treasure handle. */
async function requestReveal(s: Stack, caller: Signer, roundId: bigint): Promise<Handle> {
  await mineTo(Number((await s.island.roundOf(roundId)).settleBlock) + REVEAL_DELAY - 1);
  await mined(s.island.connect(caller).requestReveal(roundId));
  return (await s.island.roundHandlesOf(roundId)).treasure as Handle;
}

/** A book's public state as a plain list: player, round, digs, published. */
async function bookState(s: Stack, bookId: bigint): Promise<[string, bigint, bigint, boolean]> {
  const b = await s.island.bookOf(bookId);
  return [b.player, b.roundId, b.digs, b.published];
}

async function roundState(s: Stack, roundId: bigint) {
  const r = await s.island.roundOf(roundId);
  return {
    stage: r.stage,
    winner: r.winner,
    winningBook: r.winningBook,
    books: r.books,
    settleBlock: r.settleBlock,
    payoutPending: r.payoutPending,
    clearTreasure: r.clearTreasure,
  };
}

/** [I3.1] The island holds exactly the open pot, the next pot and every pot won and not yet paid. */
async function expectConserved(s: Stack, unpaidRounds: bigint[] = [], stray = 0n): Promise<void> {
  const open = await s.island.openRoundId();
  let owed = (open === 0n ? 0n : await potOf(s, open)) + (await nextPotOf(s)) + stray;
  for (const roundId of unpaidRounds) owed += await potOf(s, roundId);
  expect(await heldBy(s, s.islandAddress), "island balance against pots").to.equal(owed);
}

type SettleArgs = [bigint, number, bigint, string];
type SettleOutcome = "paid" | "deferred" | "PayoutOutOfGas" | "other";

/** Tries `settle` with exactly `gas` and undoes it, so the same round can be tried again. */
async function settleOutcome(s: Stack, caller: Signer, args: SettleArgs, gas: bigint): Promise<SettleOutcome> {
  const snapshot = await ethers.provider.send("evm_snapshot", []);
  let outcome: SettleOutcome;
  try {
    const receipt = await mined(s.island.connect(caller).settle(...args, { gasLimit: gas }));
    outcome = islandEvents(s, receipt, "RoundWon")[0]!.args.payoutDeferred ? "deferred" : "paid";
  } catch (error) {
    outcome = /PayoutOutOfGas/.test((error as Error).message) ? "PayoutOutOfGas" : "other";
  }
  await ethers.provider.send("evm_revert", [snapshot]);
  return outcome;
}

const ACL_ABI = [
  "function isAllowed(bytes32 handle, address account) view returns (bool)",
  "function isAllowedForDecryption(bytes32 handle) view returns (bool)",
  "event Allowed(address indexed caller, address indexed account, bytes32 handle)",
  "event AllowedForDecryption(address indexed caller, bytes32[] handlesList)",
];

async function aclOf(s: Stack) {
  const { ACLAddress } = await fhevm.getCoprocessorConfig(s.islandAddress);
  return new ethers.Contract(ACLAddress, ACL_ABI, ethers.provider);
}
type Acl = Awaited<ReturnType<typeof aclOf>>;

/** Who Zama's access list lets use `handle`, in the order of `parties`, plus "public" when anyone may open it. */
async function whoMayOpen(acl: Acl, handle: string, parties: Party[]): Promise<string[]> {
  const names: string[] = [];
  for (const party of parties) if (await acl.getFunction("isAllowed")(handle, party.address)) names.push(party.name);
  if (await acl.getFunction("isAllowedForDecryption")(handle)) names.push("public");
  return names;
}

/** Every island value of a round and of the given books, by label, with who may use it. */
async function grantMap(s: Stack, acl: Acl, roundId: bigint, books: bigint[], parties: Party[]): Promise<Record<string, string[]>> {
  const r = await s.island.roundHandlesOf(roundId);
  const entries: [string, string][] = [
    ["treasure", r.treasure],
    ["marker", r.marker],
    ["pot", r.pot],
    ["next pot", await s.island.nextPotHandle()],
  ];
  for (const bookId of books) {
    const b = await s.island.bookHandlesOf(bookId);
    entries.push([`book ${bookId} counted`, b.counted]);
    b.squares.forEach((square, i) => square !== ethers.ZeroHash && entries.push([`book ${bookId} square ${i}`, square]));
    b.clues.forEach((clue, i) => clue !== ethers.ZeroHash && entries.push([`book ${bookId} clue ${i}`, clue]));
    b.markers.forEach((marker, i) => marker !== ethers.ZeroHash && entries.push([`book ${bookId} marker ${i}`, marker]));
  }
  const map: Record<string, string[]> = {};
  for (const [label, handle] of entries) map[label] = await whoMayOpen(acl, handle, parties);
  return map;
}

/** Square byte: column in the low 4 bits, row in the high 4 bits. The design's written clue rule. */
function referenceClue(treasure: number, square: number): number {
  const gap = (a: number, b: number) => (a >= b ? a - b : b - a);
  const d = gap(treasure & 0x0f, square & 0x0f) + gap(treasure >> 4, square >> 4);
  if (d === 0) return 5;
  if (d <= 1) return 4;
  if (d <= 3) return 3;
  if (d <= 6) return 2;
  if (d <= 10) return 1;
  return 0;
}

/** A small seeded generator so the sampled pairs are the same on every run. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("SharedIsland unit", function () {
  this.timeout(1_800_000);

  let owner: Signer;
  let alice: Signer;
  let bob: Signer;
  let carol: Signer;
  let dave: Signer;
  let erin: Signer;

  before(async function () {
    [owner, alice, bob, carol, dave, erin] = await ethers.getSigners();
  });

  describe("1. constructor", function () {
    it("deploys with valid arguments, records them, opens no round, and carries the spec's constants", async function () {
      const s = await deployStack(owner);
      expect([await s.island.cusdt(), await s.island.usdt()]).to.deep.equal([s.cusdtAddress, s.usdtAddress]);
      expect(await s.island.revealDelay()).to.equal(BigInt(REVEAL_DELAY));
      expect([await s.island.owner(), await s.island.pendingOwner()]).to.deep.equal([owner.address, ethers.ZeroAddress]);
      expect(await s.island.paused()).to.equal(false);
      expect([await s.island.roundCount(), await s.island.openRoundId(), await s.island.bookCount()]).to.deep.equal([0n, 0n, 0n]);
      expect(await s.island.nextPotHandle()).to.equal(ethers.ZeroHash);
      expect([
        await s.island.ENTRY_FEE(),
        await s.island.POT_SHARE(),
        await s.island.NEXT_SHARE(),
        await s.island.SHOVELS(),
        await s.island.UNCOUNTED_CLUE(),
        await s.island.MIN_REVEAL_DELAY(),
        await s.island.MAX_SPONSOR_PER_CALL(),
        await s.island.PAYOUT_GAS(),
      ]).to.deep.equal([FEE, POT_SHARE, NEXT_SHARE, 6n, BigInt(UNCOUNTED_CLUE), 96n, MAX_SPONSOR_PER_CALL, 3_000_000n]);
      expect(POT_SHARE + NEXT_SHARE).to.equal(FEE);
    });

    it("refuses a cUSDT that wraps a different token (WrongUnderlying)", async function () {
      const s = await deployStack(owner);
      const other = await ethers.deployContract("TestUSDT");
      const factory = await ethers.getContractFactory("SharedIsland");
      await expect(factory.deploy(s.cusdt, other, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(factory, "WrongUnderlying");
    });

    it("refuses a plain token or a cUSDT without 6 decimals (WrongDecimals), and a wrap rate other than 1 (WrongRate)", async function () {
      const usdt = await ethers.deployContract("TestUSDT");
      const factory = await ethers.getContractFactory("SharedIsland");

      const plain18 = await ethers.deployContract("HookCaller", [ethers.ZeroAddress, 18, 1]);
      const overPlain18 = await ethers.deployContract("HookCaller", [await plain18.getAddress(), 6, 1]);
      await expect(factory.deploy(overPlain18, plain18, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(factory, "WrongDecimals");

      const wrapper18 = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 18, 1]);
      await expect(factory.deploy(wrapper18, usdt, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(factory, "WrongDecimals");

      const rate1000 = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 6, 1000]);
      await expect(factory.deploy(rate1000, usdt, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(factory, "WrongRate");

      const fine = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 6, 1]);
      await (await factory.deploy(fine, usdt, REVEAL_DELAY, owner.address)).waitForDeployment();
    });

    it("refuses a reveal delay under 96 blocks and accepts 96 (RevealDelayTooShort) [I2.5]", async function () {
      const s = await deployStack(owner);
      const factory = await ethers.getContractFactory("SharedIsland");
      await expect(factory.deploy(s.cusdt, s.usdt, 95, owner.address)).to.be.revertedWithCustomError(factory, "RevealDelayTooShort");
      await (await factory.deploy(s.cusdt, s.usdt, 96, owner.address)).waitForDeployment();
    });

    it("refuses the zero owner (OwnableInvalidOwner)", async function () {
      const s = await deployStack(owner);
      const factory = await ethers.getContractFactory("SharedIsland");
      await expect(factory.deploy(s.cusdt, s.usdt, REVEAL_DELAY, ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "OwnableInvalidOwner");
    });
  });

  describe("2. openRound [I4.1, I4.2, I4.3]", function () {
    it("anyone opens round 1: an empty public pot, an empty public marker, a sealed treasure, and RoundOpened with the pot handle", async function () {
      const s = await deployStack(owner);
      const acl = await aclOf(s);
      const receipt = await mined(s.island.connect(dave).openRound());
      const opened = islandEvents(s, receipt, "RoundOpened");
      const handles = await s.island.roundHandlesOf(1n);
      expect([opened.length, opened[0]!.args.roundId, opened[0]!.args.pot]).to.deep.equal([1, 1n, handles.pot]);
      expect([await s.island.roundCount(), await s.island.openRoundId()]).to.deep.equal([1n, 1n]);
      expect(await roundState(s, 1n)).to.include({ stage: STAGE.Open, winner: ethers.ZeroAddress, winningBook: 0n, books: 0n, settleBlock: 0n });
      expect((await s.island.roundOf(1n)).openBlock).to.equal(BigInt(receipt.blockNumber));
      expect([await potOf(s, 1n), await markerOf(handles.marker as Handle), await nextPotOf(s)]).to.deep.equal([0n, 0n, 0n]);

      const parties: Party[] = [
        { name: "stranger", address: dave.address },
        { name: "token", address: s.cusdtAddress },
        { name: "island", address: s.islandAddress },
      ];
      expect(await whoMayOpen(acl, handles.treasure, parties)).to.deep.equal(["island"]);
      expect(await whoMayOpen(acl, handles.marker, parties)).to.deep.equal(["island", "public"]);
      expect(await whoMayOpen(acl, handles.pot, parties)).to.deep.equal(["island", "public"]);
      // Before the first counted book ever, the pot and the amount set aside are the same public constant:
      // a plain encryption of zero made in one block has one handle.
      expect(await s.island.nextPotHandle()).to.equal(handles.pot);
    });

    it("reverts RoundAlreadyOpen while a round is open and EnforcedPause while paused", async function () {
      const s = await deployStack(owner);
      await mined(s.island.connect(owner).pause());
      await expect(s.island.connect(dave).openRound()).to.be.revertedWithCustomError(s.island, "EnforcedPause");
      await mined(s.island.connect(owner).unpause());
      await mined(s.island.connect(dave).openRound());
      await expect(s.island.connect(dave).openRound()).to.be.revertedWithCustomError(s.island, "RoundAlreadyOpen");
      expect(await s.island.roundCount()).to.equal(1n);
    });

    it("two rounds get two different treasures drawn at open, and a round's treasure handle never changes", async function () {
      const s = await openStack(owner, [alice]);
      const first = (await s.island.roundHandlesOf(1n)).treasure;
      const book = await enter(s, alice);
      await dig(s, alice, book, missOf(await treasureOf(s, 1n)));
      expect((await s.island.roundHandlesOf(1n)).treasure).to.equal(first);
      const won = await win(s, alice, book);
      await mined(s.island.connect(dave).settle(book, 1, won.value, won.proof));
      expect((await s.island.roundHandlesOf(1n)).treasure).to.equal(first);
      expect((await s.island.roundHandlesOf(2n)).treasure).to.not.equal(first);
    });
  });

  describe("3. hook guards [C3.6]", function () {
    it("NotToken: a stranger calling the hook of a cUSDT island directly, or a fake token calling it", async function () {
      const s = await openStack(owner, []);
      await expect(
        s.island.connect(dave).onConfidentialTransferReceived(dave.address, dave.address, ethers.ZeroHash, "0x"),
      ).to.be.revertedWithCustomError(s.island, "NotToken");
      const fake = await ethers.deployContract("HookCaller", [s.usdtAddress, 6, 1]);
      await expect(fake.callHook(s.islandAddress, alice.address, alice.address, FEE, "0x")).to.be.revertedWithCustomError(s.island, "NotToken");
      expect(await s.island.bookCount()).to.equal(0n);
    });

    it("OperatorNotAllowed: operator unlike from, from the fake token and through a real cUSDT operator", async function () {
      const h = await deployHookStack(owner);
      await expect(callHook(h, bob.address, alice.address)).to.be.revertedWithCustomError(h.island, "OperatorNotAllowed");

      const s = await openStack(owner, [alice]);
      const until = (await ethers.provider.getBlock("latest"))!.timestamp + 3_600;
      await mined(s.cusdt.connect(alice).setOperator(bob.address, until));
      const input = await fhevm.helpers.encryptUint64({ value: FEE, contractAddress: s.cusdtAddress, userAddress: bob.address });
      const before = await balanceOf(s, alice);
      await expect(
        s.cusdt
          .connect(bob)
          ["confidentialTransferFromAndCall(address,address,bytes32,bytes,bytes)"](alice.address, s.islandAddress, input.externalEuint64, input.inputProof, "0x"),
      ).to.be.revertedWithCustomError(s.island, "OperatorNotAllowed");
      expect(await balanceOf(s, alice)).to.equal(before);
      expect(await s.island.bookCount()).to.equal(0n);
    });

    it("BadPlayer: from is the zero address or the island itself", async function () {
      const h = await deployHookStack(owner);
      await expect(callHook(h, ethers.ZeroAddress, ethers.ZeroAddress)).to.be.revertedWithCustomError(h.island, "BadPlayer");
      await expect(callHook(h, h.islandAddress, h.islandAddress)).to.be.revertedWithCustomError(h.island, "BadPlayer");
    });

    it("DataNotEmpty: any data at all", async function () {
      const h = await deployHookStack(owner);
      await expect(callHook(h, alice.address, alice.address, FEE, "0x00")).to.be.revertedWithCustomError(h.island, "DataNotEmpty");
    });

    it("EnforcedPause while the owner has paused, and NoOpenRound before the first round", async function () {
      const h = await deployHookStack(owner);
      await mined(h.island.connect(owner).pause());
      await expect(callHook(h, alice.address, alice.address)).to.be.revertedWithCustomError(h.island, "EnforcedPause");

      const closed = await deployHookStack(owner, false);
      await expect(callHook(closed, alice.address, alice.address)).to.be.revertedWithCustomError(closed.island, "NoOpenRound");
      expect(await closed.island.bookCount()).to.equal(0n);
    });

    it("checks run in the documented order: a call failing two checks gets the earlier error", async function () {
      const closed = await deployHookStack(owner, false);
      await mined(closed.island.connect(owner).pause());
      const { hook, island } = closed;
      const zero = ethers.ZeroAddress;
      await expect(island.connect(dave).onConfidentialTransferReceived(bob.address, zero, ethers.ZeroHash, "0x00")).to.be.revertedWithCustomError(
        island,
        "NotToken",
      );
      await expect(hook.callHook(island, bob.address, zero, FEE, "0x00")).to.be.revertedWithCustomError(island, "OperatorNotAllowed");
      await expect(hook.callHook(island, zero, zero, FEE, "0x00")).to.be.revertedWithCustomError(island, "BadPlayer");
      await expect(hook.callHook(island, alice.address, alice.address, FEE, "0x00")).to.be.revertedWithCustomError(island, "DataNotEmpty");
      await expect(hook.callHook(island, alice.address, alice.address, FEE, "0x")).to.be.revertedWithCustomError(island, "EnforcedPause");
      await mined(island.connect(owner).unpause());
      await expect(hook.callHook(island, alice.address, alice.address, FEE, "0x")).to.be.revertedWithCustomError(island, "NoOpenRound");
    });

    it("[I3.2] the hook returns the very handle it stores as counted: true for exactly 5 cUSDT, false for 4 and 6", async function () {
      const h = await deployHookStack(owner);
      const hookAddress = ethers.getAddress(await h.hook.getAddress());
      for (const [player, amount] of [
        [alice, 4n * CUSDT],
        [bob, FEE],
        [carol, 6n * CUSDT],
      ] as const) {
        const receipt = await mined(callHook(h, player.address, player.address, amount));
        const answered = receipt.logs
          .filter((log) => ethers.getAddress(log.address) === hookAddress)
          .map((log) => h.hook.interface.parseLog(log))
          .find((event) => event?.name === "HookAnswered");
        const counted = (await h.island.bookHandlesOf(await h.island.bookCount())).counted;
        expect(answered?.args.answer).to.equal(counted);
        expect(await fhevm.cleartextDb.readBool({ ebool: counted as Handle })).to.equal(amount === FEE);
      }
    });
  });

  describe("4. entering through cUSDT transfer-and-call [I3.2]", function () {
    it("keeps exactly the 5 cUSDT fee, refunds 0, 4, 6 and the whole balance exactly, and moves the pot and the next pot only for the counted book", async function () {
      const players = [alice, bob, carol, dave, erin];
      const fees = [0n, 4n * CUSDT, FEE, 6n * CUSDT, OUTFIT];
      const s = await openStack(owner, players);

      let counted = 0n;
      for (const [i, player] of players.entries()) {
        const before = await balanceOf(s, player);
        const bookId = await enter(s, player, fees[i]!);
        expect(bookId).to.equal(BigInt(i + 1));
        const kept = fees[i] === FEE ? FEE : 0n;
        if (kept > 0n) counted++;
        expect(await balanceOf(s, player), `fee ${fees[i]}`).to.equal(before - kept);
        expect(await fhevm.cleartextDb.readBool({ ebool: (await s.island.bookHandlesOf(bookId)).counted as Handle })).to.equal(fees[i] === FEE);
        expect([await potOf(s, 1n), await nextPotOf(s)], `after fee ${fees[i]}`).to.deep.equal([counted * POT_SHARE, counted * NEXT_SHARE]);
        expect((await s.island.bookOf(bookId)).player).to.equal(player.address);
        await expectConserved(s);
      }
      expect([await s.island.bookCount(), (await s.island.roundOf(1n)).books]).to.deep.equal([5n, 5n]);
      expect(await heldBy(s, s.islandAddress)).to.equal(FEE);
    });

    it("BookBought carries the round, the book, the player and the new pot handle, which anyone can decrypt", async function () {
      const s = await openStack(owner, [alice]);
      const acl = await aclOf(s);
      const receipt = await mined(sendFee(s, alice, FEE));
      const bought = islandEvents(s, receipt, "BookBought")[0]!;
      const pot = (await s.island.roundHandlesOf(1n)).pot;
      expect([bought.args.roundId, bought.args.bookId, bought.args.player, bought.args.pot]).to.deep.equal([1n, 1n, alice.address, pot]);
      expect(await acl.getFunction("isAllowedForDecryption")(pot)).to.equal(true);
      expect(BigInt((await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: pot as Handle })).clearValue)).to.equal(POT_SHARE);
    });

    it("a player may hold several books in one round, each with its own six shovels and its own fee", async function () {
      const s = await openStack(owner, [alice]);
      const first = await enter(s, alice);
      const second = await enter(s, alice);
      expect([first, second]).to.deep.equal([1n, 2n]);
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - 2n * FEE);
      expect(await potOf(s, 1n)).to.equal(2n * POT_SHARE);
      const miss = missOf(await treasureOf(s, 1n));
      for (let i = 0; i < 6; i++) await dig(s, alice, first, miss);
      await dig(s, alice, second, miss);
      expect([(await s.island.bookOf(first)).digs, (await s.island.bookOf(second)).digs]).to.deep.equal([6n, 1n]);
    });
  });

  describe("5. grant audit [I1.1, I1.4]", function () {
    it("only the island may use any round value, plus each player on their own clues and anyone on the marker and the pot, until reveal and publish open exactly what they promise", async function () {
      const s = await openStack(owner, [alice, bob]);
      const acl = await aclOf(s);
      const parties: Party[] = [
        { name: "alice", address: alice.address },
        { name: "bob", address: bob.address },
        { name: "stranger", address: dave.address },
        { name: "token", address: s.cusdtAddress },
        { name: "island", address: s.islandAddress },
      ];
      const sealed = ["island"];
      const open = ["island", "public"];
      // At the very first open the amount set aside is the same public zero as the pot (one handle).
      const expected: Record<string, string[]> = { treasure: sealed, marker: open, pot: open, "next pot": open };
      expect(await grantMap(s, acl, 1n, [], parties)).to.deep.equal(expected);

      const aliceBook = await enter(s, alice);
      const bobBook = await enter(s, bob);
      expected["next pot"] = sealed;
      expected[`book ${aliceBook} counted`] = sealed;
      expected[`book ${bobBook} counted`] = sealed;
      expect(await grantMap(s, acl, 1n, [aliceBook, bobBook], parties)).to.deep.equal(expected);

      const treasureHandle = (await s.island.roundHandlesOf(1n)).treasure as Handle;
      for (const user of [alice, bob, dave]) {
        const error = await refusal(fhevm.helpers.decryptUint8({ euint8: treasureHandle, contractAddress: s.islandAddress, userAddress: user.address }));
        expect(error.message).to.match(/is not authorized to decrypt/);
      }
      expect((await refusal(fhevm.helpers.decryptPublicUint8({ euint8: treasureHandle }))).message).to.match(/is not allowed for public decryption/);

      const treasure = await treasureOf(s, 1n);
      const moves: [Signer, bigint, string, number][] = [
        [alice, aliceBook, "alice", missOf(treasure)],
        [bob, bobBook, "bob", treasure ^ 0x01],
        [alice, aliceBook, "alice", treasure ^ 0x10],
        [bob, bobBook, "bob", treasure],
        [alice, aliceBook, "alice", treasure],
      ];
      const digsOf: Record<string, number> = {};
      let last: Dig | undefined;
      for (const [player, bookId, name, square] of moves) {
        last = await dig(s, player, bookId, square);
        const i = (digsOf[name] = (digsOf[name] ?? 0) + 1) - 1;
        expected[`book ${bookId} square ${i}`] = sealed;
        expected[`book ${bookId} clue ${i}`] = [name, "island"];
        expected[`book ${bookId} marker ${i}`] = open;
        expect(await grantMap(s, acl, 1n, [aliceBook, bobBook], parties), `after ${name}'s dig ${i}`).to.deep.equal(expected);

        const rival = player === alice ? bob : alice;
        const error = await refusal(openClue(s, rival, last.clue));
        expect(error.message).to.match(/is not authorized to decrypt/);
        expect((await refusal(fhevm.helpers.decryptPublicUint8({ euint8: last.clue }))).message).to.match(/is not allowed for public decryption/);
      }

      const { value, proof } = await markerProof(last!.marker);
      expect(value).to.equal(bobBook);
      const settled = await mined(s.island.connect(dave).settle(aliceBook, 2, value, proof));
      expect(await grantMap(s, acl, 1n, [aliceBook, bobBook], parties)).to.deep.equal(expected);
      expect(await whoMayOpen(acl, (await s.island.roundHandlesOf(2n)).treasure, parties)).to.deep.equal(sealed);

      await mineTo(settled.blockNumber + REVEAL_DELAY - 1);
      await mined(s.island.connect(dave).requestReveal(1n));
      expected.treasure = open;
      expect(await grantMap(s, acl, 1n, [aliceBook, bobBook], parties)).to.deep.equal(expected);

      await mined(s.island.connect(alice).publish(aliceBook));
      expected[`book ${aliceBook} counted`] = open;
      for (let i = 0; i < 3; i++) {
        expected[`book ${aliceBook} square ${i}`] = open;
        expected[`book ${aliceBook} clue ${i}`] = ["alice", "island", "public"];
      }
      expect(await grantMap(s, acl, 1n, [aliceBook, bobBook], parties)).to.deep.equal(expected);
    });

    it("[I1.4] in the same transaction, a player contract cannot use the treasure, the marker, the pots, its counted flag or a rival's square and clue", async function () {
      const s = await openStack(owner, [bob]);
      const probe: IslandProbe = await ethers.deployContract("IslandProbe", [s.island]);
      const probeAddress = await probe.getAddress();
      await outfit(s, owner, probeAddress);

      const bobBook = await enter(s, bob);
      const rival = await dig(s, bob, bobBook, 0x21);
      const rivalSquare = (await s.island.bookHandlesOf(bobBook)).squares[0]!;

      const fee = await fhevm.helpers.encryptUint64({ value: FEE, contractAddress: s.cusdtAddress, userAddress: probeAddress });
      const square = await fhevm.helpers.encryptUint8({ value: 0x5a, contractAddress: s.islandAddress, userAddress: probeAddress });
      const receipt = await mined(probe.run(fee.externalEuint64, fee.inputProof, square.externalEuint8, square.inputProof, rivalSquare, rival.clue));

      const bookId = await s.island.bookCount();
      expect(await bookState(s, bookId)).to.deep.equal([probeAddress, 1n, 1n, false]);
      const r = await s.island.roundHandlesOf(1n);
      const b = await s.island.bookHandlesOf(bookId);
      expect(await fhevm.cleartextDb.readBool({ ebool: b.counted as Handle })).to.equal(true);

      const targets = ["treasure", "marker", "pot", "next pot", "counted", "square", "clue", "rival square", "rival clue"];
      const actions = ["allowThis", "compute", "makePublic"];
      const handles = [r.treasure, r.marker, r.pot, await s.island.nextPotHandle(), b.counted, b.squares[0], b.clues[0], rivalSquare, rival.clue];
      const refusals = new ethers.Interface(["error SenderNotAllowed(address sender)", "error ACLNotAllowed(bytes32 handle, address account)"]);
      const tries = receipt.logs
        .filter((log) => log.address === probeAddress)
        .map((log) => probe.interface.parseLog(log))
        .filter((event) => event?.name === "Tried");
      expect(tries.length).to.equal(27);

      const outcomes: Record<string, string> = {};
      for (const [i, tried] of tries.entries()) {
        const [target, action] = [Number(tried!.args.target), Number(tried!.args.action)];
        expect([target, action], `try ${i}`).to.deep.equal([Math.floor(i / 3), i % 3]);
        expect(tried!.args.handle).to.equal(handles[target]);
        const key = `${targets[target]} ${actions[action]}`;
        if (tried!.args.succeeded) {
          outcomes[key] = "used";
          continue;
        }
        const refused = refusals.parseError(tried!.args.reason);
        expect(refused, `${key} reverted for another reason: ${tried!.args.reason}`).to.not.equal(null);
        expect(refused!.name === "SenderNotAllowed" ? refused!.args.sender : refused!.args.account, key).to.equal(probeAddress);
        if (refused!.name === "ACLNotAllowed") expect(refused!.args.handle, key).to.equal(handles[target]);
        outcomes[key] = refused!.name;
      }

      const sealed = { allowThis: "SenderNotAllowed", compute: "ACLNotAllowed", makePublic: "SenderNotAllowed" };
      const expected: Record<string, string> = {};
      // The marker and the pot are public to read. Computing on them, keeping them or re-granting them
      // still needs the access list, and only the island is on it.
      for (const target of ["treasure", "marker", "pot", "next pot", "counted", "rival square", "rival clue"]) {
        for (const [action, error] of Object.entries(sealed)) expected[`${target} ${action}`] = error;
      }
      // All three uses of its own dug square go through: Zama's library lends every verified input back
      // to whoever sent it for the rest of the transaction. That is no secret: the player chose the square.
      for (const action of actions) expected[`square ${action}`] = "used";
      for (const action of actions) expected[`clue ${action}`] = "used";
      expect(outcomes).to.deep.equal(expected);
    });
  });

  describe("6. dig", function () {
    it("reverts UnknownBook for an id never bought, NotPlayer for anyone but the book's player, and RoundNotOpen once the round is settled", async function () {
      const s = await openStack(owner, [alice, bob]);
      const book = await enter(s, alice);
      const spare = await enter(s, alice);
      const input = await digInput(s, alice, 0x11);
      await expect(s.island.connect(alice).dig(UNKNOWN, input.externalEuint8, input.inputProof)).to.be.revertedWithCustomError(s.island, "UnknownBook");
      await expect(s.island.connect(alice).dig(0, input.externalEuint8, input.inputProof)).to.be.revertedWithCustomError(s.island, "UnknownBook");
      const forBob = await digInput(s, bob, 0x11);
      await expect(s.island.connect(bob).dig(book, forBob.externalEuint8, forBob.inputProof)).to.be.revertedWithCustomError(s.island, "NotPlayer");

      const won = await win(s, alice, book);
      await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      const late = await digInput(s, alice, 0x12);
      await expect(s.island.connect(alice).dig(spare, late.externalEuint8, late.inputProof)).to.be.revertedWithCustomError(s.island, "RoundNotOpen");
      expect((await s.island.bookOf(spare)).digs).to.equal(0n);
    });

    it("the seventh dig of a book reverts NoShovelsLeft", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      const miss = missOf(await treasureOf(s, 1n));
      for (let i = 0; i < 6; i++) expect((await dig(s, alice, book, miss)).index).to.equal(BigInt(i));
      const input = await digInput(s, alice, miss);
      await expect(s.island.connect(alice).dig(book, input.externalEuint8, input.inputProof)).to.be.revertedWithCustomError(s.island, "NoShovelsLeft");
      expect((await s.island.bookOf(book)).digs).to.equal(6n);
    });

    it("checks run in the documented order: UnknownBook, NotPlayer, RoundNotOpen, NoShovelsLeft, EmptyProof", async function () {
      const s = await openStack(owner, [alice, bob]);
      const full = await enter(s, alice);
      const winner = await enter(s, bob);
      const miss = missOf(await treasureOf(s, 1n));
      for (let i = 0; i < 6; i++) await dig(s, alice, full, miss);

      await expect(s.island.connect(dave).dig(UNKNOWN, ethers.ZeroHash, "0x")).to.be.revertedWithCustomError(s.island, "UnknownBook");
      await expect(s.island.connect(alice).dig(full, ethers.ZeroHash, "0x")).to.be.revertedWithCustomError(s.island, "NoShovelsLeft");

      const won = await win(s, bob, winner);
      await mined(s.island.connect(bob).settle(winner, 0, won.value, won.proof));
      await expect(s.island.connect(dave).dig(full, ethers.ZeroHash, "0x")).to.be.revertedWithCustomError(s.island, "NotPlayer");
      await expect(s.island.connect(alice).dig(full, ethers.ZeroHash, "0x")).to.be.revertedWithCustomError(s.island, "RoundNotOpen");

      const fresh = await enter(s, alice);
      await expect(s.island.connect(alice).dig(fresh, ethers.ZeroHash, "0x")).to.be.revertedWithCustomError(s.island, "EmptyProof");
    });

    it("[C1.3] refuses an empty proof, even with a clue handle, and a proof for another user, another contract or another type", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      const { clue } = await dig(s, alice, book, 0x33);

      await expect(s.island.connect(alice).dig(book, clue, "0x")).to.be.revertedWithCustomError(s.island, "EmptyProof");
      const fresh = await digInput(s, alice, 0x44);
      await expect(s.island.connect(alice).dig(book, fresh.externalEuint8, "0x")).to.be.revertedWithCustomError(s.island, "EmptyProof");

      const forDave = await digInput(s, dave, 0x44);
      expect((await refusal(s.island.connect(alice).dig(book, forDave.externalEuint8, forDave.inputProof))).message).to.match(/InvalidSigner/);
      const other = await ethers.deployContract("SharedIsland", [s.cusdt, s.usdt, REVEAL_DELAY, owner.address]);
      const forOther = await fhevm.helpers.encryptUint8({ value: 0x44, contractAddress: await other.getAddress(), userAddress: alice.address });
      expect((await refusal(s.island.connect(alice).dig(book, forOther.externalEuint8, forOther.inputProof))).message).to.match(/InvalidSigner/);
      const wrongType = await fhevm.helpers.encryptUint16({ value: 0x44, contractAddress: s.islandAddress, userAddress: alice.address });
      expect((await refusal(s.island.connect(alice).dig(book, wrongType.externalEuint16, wrongType.inputProof))).message).to.match(/InvalidType/);

      expect((await s.island.bookOf(book)).digs).to.equal(1n);
      await dig(s, alice, book, 0x44);
      expect((await s.island.bookOf(book)).digs).to.equal(2n);
    });

    it("a rival cannot replay a player's encrypted square: the proof is bound to the player who made it", async function () {
      const s = await openStack(owner, [alice, bob]);
      const aliceBook = await enter(s, alice);
      const bobBook = await enter(s, bob);
      const input = await digInput(s, alice, await treasureOf(s, 1n));
      expect((await refusal(s.island.connect(bob).dig(bobBook, input.externalEuint8, input.inputProof))).message).to.match(/InvalidSigner/);
      expect((await s.island.bookOf(bobBook)).digs).to.equal(0n);
      await mined(s.island.connect(alice).dig(aliceBook, input.externalEuint8, input.inputProof));
      expect(await markerOf((await s.island.roundHandlesOf(1n)).marker as Handle)).to.equal(aliceBook);
    });

    it("Dug carries the round, the book, the zero-based dig index, the stored clue handle and the stored marker handle, which is the round's marker", async function () {
      const s = await openStack(owner, [alice]);
      const acl = await aclOf(s);
      const book = await enter(s, alice);
      for (let i = 0; i < 3; i++) {
        const input = await digInput(s, alice, 0x10 + i);
        const receipt = await mined(s.island.connect(alice).dig(book, input.externalEuint8, input.inputProof));
        const dug = islandEvents(s, receipt, "Dug")[0]!;
        const handles = await s.island.bookHandlesOf(book);
        expect([dug.args.roundId, dug.args.bookId, dug.args.digIndex, dug.args.clue, dug.args.marker]).to.deep.equal([
          1n,
          book,
          BigInt(i),
          handles.clues[i],
          handles.markers[i],
        ]);
        expect((await s.island.roundHandlesOf(1n)).marker).to.equal(handles.markers[i]);
        expect(await acl.getFunction("isAllowedForDecryption")(handles.markers[i])).to.equal(true);
      }
      const handles = await s.island.bookHandlesOf(book);
      expect(new Set(handles.markers.slice(0, 3)).size).to.equal(3);
      expect(handles.markers.slice(3)).to.deep.equal([ethers.ZeroHash, ethers.ZeroHash, ethers.ZeroHash]);
    });

    it("[I1.2, C2.1] one treasure dug at all 256 squares by counted books: every clue is the written rule and the marker is zero after every miss, at every distance", async function () {
      const s = await openStack(owner, [alice]);
      await outfit(s, alice, alice.address, 200n * CUSDT);
      const treasure = await treasureOf(s, 1n);
      let book = 0n;
      let used = 6;
      const distances = new Set<number>();
      for (let square = 0; square < 256; square++) {
        if (square === treasure) continue;
        if (used === 6) {
          book = await enter(s, alice);
          used = 0;
        }
        const dug = await dig(s, alice, book, square);
        used++;
        expect(await fhevm.cleartextDb.readUint8({ euint8: dug.clue }), `clue at square ${square}`).to.equal(referenceClue(treasure, square));
        expect(await markerOf(dug.marker), `marker after a miss at square ${square}`).to.equal(0n);
        distances.add(Math.abs((treasure & 15) - (square & 15)) + Math.abs((treasure >> 4) - (square >> 4)));
      }
      expect(distances.has(1) && distances.size >= 15).to.equal(true);
      if (used === 6) book = await enter(s, alice);
      const hit = await dig(s, alice, book, treasure);
      expect(await openClue(s, alice, hit.clue)).to.equal(5);
      expect(await markerOf(hit.marker)).to.equal(book);
    });

    it("[I1.3] an uncounted book gets clue 7 on every dig and never moves the marker, even on the treasure square; a counted book then wins", async function () {
      const s = await openStack(owner, [alice, bob]);
      const treasure = await treasureOf(s, 1n);
      for (const fee of [0n, 4n * CUSDT, 6n * CUSDT]) {
        const book = await enter(s, bob, fee);
        for (const square of [treasure, missOf(treasure), treasure ^ 0x01, treasure]) {
          const dug = await dig(s, bob, book, square);
          expect(await openClue(s, bob, dug.clue)).to.equal(UNCOUNTED_CLUE);
          expect(await markerOf(dug.marker)).to.equal(0n);
        }
      }
      expect(await potOf(s, 1n)).to.equal(0n);
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      await expect(s.island.connect(bob).settle(book, 0, won.value, won.proof)).to.emit(s.island, "RoundWon").withArgs(1n, book, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - FEE + POT_SHARE);
    });
  });

  describe("7. the first counted hit wins [I2.1]", function () {
    it("a second hit, by a rival or by the winner again, leaves the marker on the first book", async function () {
      const s = await openStack(owner, [alice, bob]);
      const aliceBook = await enter(s, alice);
      const bobBook = await enter(s, bob);
      const treasure = await treasureOf(s, 1n);

      expect(await markerOf((await dig(s, bob, bobBook, missOf(treasure))).marker)).to.equal(0n);
      const first = await dig(s, alice, aliceBook, treasure);
      expect(await markerOf(first.marker)).to.equal(aliceBook);
      const second = await dig(s, bob, bobBook, treasure);
      expect(await openClue(s, bob, second.clue)).to.equal(5);
      expect(await markerOf(second.marker)).to.equal(aliceBook);
      const again = await dig(s, alice, aliceBook, treasure);
      expect(await markerOf(again.marker)).to.equal(aliceBook);
      expect(await markerOf((await dig(s, bob, bobBook, missOf(treasure))).marker)).to.equal(aliceBook);
    });

    it("a contract that buys a book and digs four squares in one transaction is treated like any player: the marker changes at its hit and stays", async function () {
      const s = await openStack(owner, []);
      const probe: IslandProbe = await ethers.deployContract("IslandProbe", [s.island]);
      const probeAddress = await probe.getAddress();
      await outfit(s, owner, probeAddress);
      const treasure = await treasureOf(s, 1n);
      // Four digs: an entry and six digs together run past the 16,777,216 gas one transaction may use.
      const squares = [missOf(treasure), treasure, treasure ^ 0x10, treasure];
      const fee = await fhevm.helpers.encryptUint64({ value: FEE, contractAddress: s.cusdtAddress, userAddress: probeAddress });
      const inputs = [];
      for (const square of squares) inputs.push(await fhevm.helpers.encryptUint8({ value: square, contractAddress: s.islandAddress, userAddress: probeAddress }));
      await mined(
        probe.enterAndDig(
          fee.externalEuint64,
          fee.inputProof,
          inputs.map((input) => input.externalEuint8),
          inputs.map((input) => input.inputProof),
        ),
      );
      const book = await s.island.bookCount();
      const handles = await s.island.bookHandlesOf(book);
      const markers = [];
      for (const marker of handles.markers.slice(0, 4)) markers.push(await markerOf(marker as Handle));
      expect(markers).to.deep.equal([0n, book, book, book]);
      const clues = [];
      for (const clue of handles.clues.slice(0, 4)) clues.push(await fhevm.cleartextDb.readUint8({ euint8: clue as Handle }));
      expect(clues).to.deep.equal(squares.map((square) => referenceClue(treasure, square)));
      expect((await s.island.bookOf(book)).digs).to.equal(4n);
    });
  });

  describe("8. settle and claimPayout [I2.2, I2.3, I2.4, C3.8]", function () {
    it("reverts UnknownBook, NoSuchDig, NotWon for a zero value, and with Zama's signature error for a wrong value or another dig's proof", async function () {
      const s = await openStack(owner, [alice, bob]);
      const aliceBook = await enter(s, alice);
      const bobBook = await enter(s, bob);
      const treasure = await treasureOf(s, 1n);
      const miss = await dig(s, bob, bobBook, missOf(treasure));
      const zero = await markerProof(miss.marker);
      expect(zero.value).to.equal(0n);
      const won = await win(s, alice, aliceBook);

      await expect(s.island.connect(dave).settle(UNKNOWN, 0, won.value, won.proof)).to.be.revertedWithCustomError(s.island, "UnknownBook");
      await expect(s.island.connect(dave).settle(aliceBook, 1, won.value, won.proof)).to.be.revertedWithCustomError(s.island, "NoSuchDig");
      await expect(s.island.connect(dave).settle(bobBook, 0, 0, zero.proof)).to.be.revertedWithCustomError(s.island, "NotWon");
      // The winning proof against a marker that reads zero, a zero marker's proof with a book number, and
      // the true marker with the wrong book number: none is what the key holders signed.
      expect((await refusal(s.island.connect(dave).settle(bobBook, 0, won.value, won.proof))).message).to.match(/KMSInvalidSigner/);
      expect((await refusal(s.island.connect(dave).settle(bobBook, 0, bobBook, zero.proof))).message).to.match(/KMSInvalidSigner/);
      expect((await refusal(s.island.connect(dave).settle(aliceBook, 0, bobBook, won.proof))).message).to.match(/KMSInvalidSigner/);
      expect((await refusal(s.island.connect(dave).settle(aliceBook, 0, won.value, "0x"))).message).to.not.equal("");
      expect(await roundState(s, 1n)).to.include({ stage: STAGE.Open, winner: ethers.ZeroAddress });
      expect(await s.island.openRoundId()).to.equal(1n);
    });

    it("a stranger settles: the finder is paid the whole pot, the caller nothing, the round records its winner and the next round opens on the set-aside tenth", async function () {
      const s = await openStack(owner, [alice, bob, carol]);
      const aliceBook = await enter(s, alice);
      await enter(s, bob);
      await enter(s, carol, 4n * CUSDT);
      const won = await win(s, alice, aliceBook);
      await expectConserved(s);

      const settled = await mined(s.island.connect(dave).settle(aliceBook, 0, won.value, won.proof));
      expect(islandEvents(s, settled, "RoundWon")[0]!.args.toArray()).to.deep.equal([1n, aliceBook, alice.address, false]);
      expect(islandEvents(s, settled, "RoundOpened")[0]!.args.roundId).to.equal(2n);
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - FEE + 2n * POT_SHARE);
      expect(await balanceOf(s, dave)).to.equal(0n);
      expect(await roundState(s, 1n)).to.include({
        stage: STAGE.Won,
        winner: alice.address,
        winningBook: aliceBook,
        books: 3n,
        settleBlock: BigInt(settled.blockNumber),
        payoutPending: false,
      });
      expect([await s.island.openRoundId(), await potOf(s, 2n), await nextPotOf(s)]).to.deep.equal([2n, 2n * NEXT_SHARE, 0n]);
      await expectConserved(s);

      await expect(s.island.connect(dave).settle(aliceBook, 0, won.value, won.proof)).to.be.revertedWithCustomError(s.island, "RoundNotOpen");
      await expect(s.island.connect(dave).claimPayout(1n)).to.be.revertedWithCustomError(s.island, "NoPayoutPending");
    });

    it("[I2.4] a win, then 54 digs from nine free uncounted books: every later marker still names the finder, and the first proof still settles", async function () {
      const s = await openStack(owner, [alice, bob]);
      const aliceBook = await enter(s, alice);
      const won = await win(s, alice, aliceBook);
      const treasure = await treasureOf(s, 1n);

      let last: Dig | undefined;
      for (let n = 0; n < 9; n++) {
        const book = await enter(s, bob, 0n);
        for (let i = 0; i < 6; i++) {
          last = await dig(s, bob, book, i % 2 === 0 ? treasure : missOf(treasure));
          expect(await markerOf(last.marker)).to.equal(aliceBook);
        }
      }
      expect((await s.island.roundHandlesOf(1n)).marker).to.equal(last!.marker);
      expect(last!.marker).to.not.equal(won.dug.marker);
      expect(await potOf(s, 1n)).to.equal(POT_SHARE);

      await expect(s.island.connect(bob).settle(aliceBook, 0, won.value, won.proof)).to.emit(s.island, "RoundWon").withArgs(1n, aliceBook, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - FEE + POT_SHARE);
    });

    it("a later marker of the round settles it too, for the first finder, whoever's dig it was stored against", async function () {
      const s = await openStack(owner, [alice, bob]);
      const aliceBook = await enter(s, alice);
      const bobBook = await enter(s, bob);
      await win(s, alice, aliceBook);
      const later = await dig(s, bob, bobBook, 0x00);
      const { value, proof } = await markerProof(later.marker);
      expect(value).to.equal(aliceBook);
      await expect(s.island.connect(bob).settle(bobBook, 0, value, proof)).to.emit(s.island, "RoundWon").withArgs(1n, aliceBook, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - FEE + 2n * POT_SHARE);
      expect(await balanceOf(s, bob)).to.equal(OUTFIT - FEE);
    });

    it("a marker of a settled round cannot settle the next round", async function () {
      const s = await openStack(owner, [alice, bob]);
      const aliceBook = await enter(s, alice);
      const won = await win(s, alice, aliceBook);
      await mined(s.island.connect(alice).settle(aliceBook, 0, won.value, won.proof));
      const bobBook = await enter(s, bob);
      await dig(s, bob, bobBook, missOf(await treasureOf(s, 2n)));
      await expect(s.island.connect(alice).settle(aliceBook, 0, won.value, won.proof)).to.be.revertedWithCustomError(s.island, "RoundNotOpen");
      expect((await refusal(s.island.connect(alice).settle(bobBook, 0, won.value, won.proof))).message).to.match(/KMSInvalidSigner/);
      expect(await roundState(s, 2n)).to.include({ stage: STAGE.Open });
    });

    it("a blocked winner's pot is deferred and the next round still opens; a claim while blocked keeps it pending, and a stranger's claim pays once", async function () {
      const blocking = await deployBlocking();
      const s = await openStack(owner, [alice, bob], blocking);
      const aliceBook = await enter(s, alice);
      await enter(s, bob);
      const won = await win(s, alice, aliceBook);

      await mined(blocking.connect(owner).setBlocked(alice.address, true));
      const before = await balanceOf(s, alice);
      await expect(s.island.connect(dave).settle(aliceBook, 0, won.value, won.proof)).to.emit(s.island, "RoundWon").withArgs(1n, aliceBook, alice.address, true);
      expect(await roundState(s, 1n)).to.include({ stage: STAGE.Won, payoutPending: true, winner: alice.address });
      expect(await s.island.openRoundId()).to.equal(2n);
      expect(await balanceOf(s, alice)).to.equal(before);
      await expectConserved(s, [1n]);

      await expect(s.island.connect(dave).claimPayout(1n)).to.be.revertedWithCustomError(blocking, "ReceiverBlocked");
      expect((await s.island.roundOf(1n)).payoutPending).to.equal(true);

      const carolBook = await enter(s, carol);
      void carolBook;
      await expectConserved(s, [1n]);

      await mined(blocking.connect(owner).setBlocked(alice.address, false));
      await expect(s.island.connect(dave).claimPayout(1n)).to.emit(s.island, "PayoutClaimed").withArgs(1n);
      expect((await s.island.roundOf(1n)).payoutPending).to.equal(false);
      expect(await balanceOf(s, alice)).to.equal(before + 2n * POT_SHARE);
      await expect(s.island.connect(dave).claimPayout(1n)).to.be.revertedWithCustomError(s.island, "NoPayoutPending");
      await expectConserved(s);
    });

    it("claimPayout reverts NoPayoutPending for an unknown round, an open round and a round paid at settle", async function () {
      const s = await openStack(owner, [alice]);
      await expect(s.island.connect(dave).claimPayout(UNKNOWN)).to.be.revertedWithCustomError(s.island, "NoPayoutPending");
      await expect(s.island.connect(dave).claimPayout(1n)).to.be.revertedWithCustomError(s.island, "NoPayoutPending");
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      await expect(s.island.connect(dave).claimPayout(1n)).to.be.revertedWithCustomError(s.island, "NoPayoutPending");
    });

    it("settle given just enough gas to reach the payment but too little for it reverts PayoutOutOfGas and leaves the round open", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      const args: SettleArgs = [book, 0, won.value, won.proof];

      // The lowest run of limits that reach the payment but starve it; its middle is used so a small
      // shift in the mock's gas between the probe and the real call cannot push it out of the run.
      let low: bigint | undefined;
      let high: bigint | undefined;
      for (let gas = 30_000n; gas < 5_000_000n; gas += 1_000n) {
        const starved = (await settleOutcome(s, alice, args, gas)) === "PayoutOutOfGas";
        if (starved) {
          low ??= gas;
          high = gas;
          if (high - low >= 20_000n) break;
        } else if (low !== undefined) break;
      }
      expect(low !== undefined, "no gas limit reached the payment and starved it").to.equal(true);
      const gasLimit = (low! + high!) / 2n;

      const before = await balanceOf(s, alice);
      await expect(s.island.connect(alice).settle(...args, { gasLimit })).to.be.revertedWithCustomError(s.island, "PayoutOutOfGas");
      expect(await roundState(s, 1n)).to.include({ stage: STAGE.Open, settleBlock: 0n, payoutPending: false });
      expect([await s.island.openRoundId(), await s.island.roundCount()]).to.deep.equal([1n, 1n]);
      expect(await balanceOf(s, alice)).to.equal(before);

      await expect(s.island.connect(alice).settle(...args)).to.emit(s.island, "RoundWon").withArgs(1n, book, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(before + POT_SHARE);
    });

    it("[I2.3] no gas limit lets a stranger force an unblocked winner's pot into deferral", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      const args: SettleArgs = [book, 0, won.value, won.proof];
      const ceiling = (await s.island.connect(dave).settle.estimateGas(...args)) + 50_000n;

      const deferredAt: bigint[] = [];
      let paidAt = 0;
      for (let gas = 30_000n; gas <= ceiling; gas += 1_000n) {
        const outcome = await settleOutcome(s, dave, args, gas);
        if (outcome === "deferred") deferredAt.push(gas);
        if (outcome === "paid") paidAt++;
      }
      expect(paidAt, "no gas limit paid the winner").to.be.greaterThan(0);
      expect(deferredAt, `the winner's pot was deferred at gas limits ${deferredAt.join(", ")}`).to.deep.equal([]);
    });

    it("[I2.3] a stranger who uses up the compute meter before settle cannot force a deferral: settle reverts PayoutOutOfCompute and the round stays open", async function () {
      const s = await openStack(owner, [alice]);
      const burner: IslandProbe = await ethers.deployContract("IslandProbe", [s.island]);
      const book = await enter(s, alice);
      const won = await win(s, alice, book);

      // Calibrated on the mock, whose meter allows 20,000,000 per transaction: one burn round spends
      // 596,064 (two new encryptions at 32 each and a multiplication at 596,000). 33 rounds spend
      // 19,670,112 and leave 329,888: enough for the next round's draw inside settle (23,064) and too
      // little for the payment (586,032).
      const before = await balanceOf(s, alice);
      await expect(burner.connect(dave).burnThenSettle(33n, book, 0, won.value, won.proof)).to.be.revertedWithCustomError(s.island, "PayoutOutOfCompute");
      expect(await roundState(s, 1n)).to.include({ stage: STAGE.Open, payoutPending: false });
      expect([await s.island.openRoundId(), await s.island.roundCount()]).to.deep.equal([1n, 1n]);
      expect(await balanceOf(s, alice)).to.equal(before);

      await expect(burner.connect(dave).burnThenSettle(3n, book, 0, won.value, won.proof)).to.emit(s.island, "RoundWon").withArgs(1n, book, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(before + POT_SHARE);
    });

    it("[C3.8] a token that calls back into settle, claimPayout, sponsor or the hook is refused by the reentrancy guard", async function () {
      const h = await deployHookStack(owner);
      await mined(callHook(h, alice.address, alice.address));
      const book = await h.island.bookCount();
      const treasure = await fhevm.cleartextDb.readUint8({ euint8: (await h.island.roundHandlesOf(1n)).treasure as Handle });
      const input = await fhevm.helpers.encryptUint8({ value: treasure, contractAddress: h.islandAddress, userAddress: alice.address });
      const dug = await mined(h.island.connect(alice).dig(book, input.externalEuint8, input.inputProof));
      const won = await markerProof(islandEvents(h, dug, "Dug")[0]!.args.marker as Handle);
      const guard = h.island.interface.getError("ReentrancyGuardReentrantCall")!.selector;
      const selectors = async (txHash: string) => (await reentryReasons(h, txHash)).map((reason) => ethers.dataSlice(reason, 0, 4));

      // settle closes the round before it pays, so without the guard the call-back would still fail, on
      // RoundNotOpen, and the payout would still be deferred. Only the logged reason tells the two apart.
      await mined(h.hook.setReentry(h.island.interface.encodeFunctionData("settle", [book, 0, won.value, won.proof])));
      const settle = await h.island.connect(dave).settle(book, 0, won.value, won.proof);
      await expect(settle).to.emit(h.island, "RoundWon").withArgs(1n, book, alice.address, true);
      expect(await selectors(settle.hash)).to.deep.equal([guard]);
      expect((await h.island.roundOf(1n)).payoutPending).to.equal(true);

      await mined(h.hook.setReentry(h.island.interface.encodeFunctionData("claimPayout", [1n])));
      await expect(h.island.connect(dave).claimPayout(1n, NEXT_BLOCK)).to.be.revertedWithCustomError(h.island, "ReentrancyGuardReentrantCall");
      expect(await selectors(await latestTransaction())).to.deep.equal([guard]);
      expect((await h.island.roundOf(1n)).payoutPending).to.equal(true);

      await mined(h.usdt.mint(owner.address, CUSDT));
      await mined(h.usdt.connect(owner).approve(h.island, CUSDT));
      const potBefore = (await h.island.roundHandlesOf(2n)).pot;
      for (const data of [
        h.island.interface.encodeFunctionData("sponsor", [CUSDT]),
        h.island.interface.encodeFunctionData("onConfidentialTransferReceived", [alice.address, alice.address, ethers.ZeroHash, "0x"]),
      ]) {
        await mined(h.hook.setReentry(data));
        await expect(h.island.connect(owner).sponsor(CUSDT, NEXT_BLOCK)).to.be.revertedWithCustomError(h.island, "ReentrancyGuardReentrantCall");
        expect(await selectors(await latestTransaction())).to.deep.equal([guard]);
      }
      expect((await h.island.roundHandlesOf(2n)).pot).to.equal(potBefore);

      await mined(h.hook.setReentry("0x"));
      await expect(h.island.connect(dave).claimPayout(1n)).to.emit(h.island, "PayoutClaimed").withArgs(1n);
    });
  });

  describe("9. between the winning dig and the settle [I3.3]", function () {
    it("a fee that lands after the winning dig comes back in full, its book gets the constant clue, and neither pot moves", async function () {
      const s = await openStack(owner, [alice, bob, carol]);
      const aliceBook = await enter(s, alice);
      const bobBook = await enter(s, bob);
      const won = await win(s, alice, aliceBook);
      const pots = [await potOf(s, 1n), await nextPotOf(s)];

      const lateBook = await enter(s, carol);
      expect(await balanceOf(s, carol)).to.equal(OUTFIT);
      expect(await fhevm.cleartextDb.readBool({ ebool: (await s.island.bookHandlesOf(lateBook)).counted as Handle })).to.equal(false);
      expect([await potOf(s, 1n), await nextPotOf(s)]).to.deep.equal(pots);
      const lateDig = await dig(s, carol, lateBook, await treasureOf(s, 1n));
      expect(await openClue(s, carol, lateDig.clue)).to.equal(UNCOUNTED_CLUE);

      // A book counted before the win keeps its real clues, and loses the race.
      const bobDig = await dig(s, bob, bobBook, await treasureOf(s, 1n));
      expect(await openClue(s, bob, bobDig.clue)).to.equal(5);
      await expectConserved(s);

      await mined(s.island.connect(carol).settle(aliceBook, 0, won.value, won.proof));
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - FEE + 2n * POT_SHARE);
      expect(await balanceOf(s, bob)).to.equal(OUTFIT - FEE);
      expect(await balanceOf(s, carol)).to.equal(OUTFIT);
      await expectConserved(s);
    });

    it("a sponsor deposit made after the winning dig goes to that winner", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      await mined(s.usdt.mint(dave.address, 20n * CUSDT));
      await mined(s.usdt.connect(dave).approve(s.islandAddress, 20n * CUSDT));
      await mined(s.island.connect(dave).sponsor(20n * CUSDT));
      await mined(s.island.connect(dave).settle(book, 0, won.value, won.proof));
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - FEE + POT_SHARE + 20n * CUSDT);
      await expectConserved(s);
    });
  });

  describe("10. reveal [I2.5, C4.4]", function () {
    it("requestReveal reverts NotSettled for an unknown, an open and an already requested round", async function () {
      const s = await openStack(owner, [alice]);
      await expect(s.island.connect(dave).requestReveal(UNKNOWN)).to.be.revertedWithCustomError(s.island, "NotSettled");
      await expect(s.island.connect(dave).requestReveal(1n)).to.be.revertedWithCustomError(s.island, "NotSettled");
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      await requestReveal(s, dave, 1n);
      await expect(s.island.connect(dave).requestReveal(1n)).to.be.revertedWithCustomError(s.island, "NotSettled");
      await expect(s.island.connect(dave).requestReveal(2n)).to.be.revertedWithCustomError(s.island, "NotSettled");
    });

    it("requestReveal reverts RevealTooEarly one block before settle + revealDelay and succeeds at it with the treasure handle", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      const settled = await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      const onTime = settled.blockNumber + REVEAL_DELAY;

      await mineTo(onTime - 2);
      await expect(s.island.connect(dave).requestReveal(1n, NEXT_BLOCK)).to.be.revertedWithCustomError(s.island, "RevealTooEarly");
      expect(await ethers.provider.getBlockNumber()).to.equal(onTime - 1);
      const treasureHandle = (await s.island.roundHandlesOf(1n)).treasure;
      const request = await s.island.connect(dave).requestReveal(1n);
      await expect(request).to.emit(s.island, "RevealRequested").withArgs(1n, treasureHandle);
      expect((await request.wait())?.blockNumber).to.equal(onTime);
      expect((await s.island.roundOf(1n)).stage).to.equal(STAGE.RevealRequested);
    });

    it("confirmReveal reverts NotRevealRequested for an unknown, an open and a settled round", async function () {
      const s = await openStack(owner, [alice]);
      await expect(s.island.connect(dave).confirmReveal(UNKNOWN, 0, "0x")).to.be.revertedWithCustomError(s.island, "NotRevealRequested");
      await expect(s.island.connect(dave).confirmReveal(1n, 0, "0x")).to.be.revertedWithCustomError(s.island, "NotRevealRequested");
      const book = await enter(s, alice);
      const won = await win(s, alice, book);
      await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      await expect(s.island.connect(dave).confirmReveal(1n, 0, "0x")).to.be.revertedWithCustomError(s.island, "NotRevealRequested");
    });

    it("confirmReveal rejects a wrong square and another round's proof, then stores and emits the proven square once", async function () {
      const s = await openStack(owner, [alice]);
      const proofs = [];
      for (const roundId of [1n, 2n]) {
        const book = await enter(s, alice);
        const won = await win(s, alice, book);
        await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
        void roundId;
      }
      for (const roundId of [1n, 2n]) {
        proofs.push(await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: await requestRevealNow(s, dave, roundId) }));
      }
      const [a, b] = proofs as [(typeof proofs)[0], (typeof proofs)[0]];
      expect(a.clearValue).to.equal(await treasureOf(s, 1n));

      const wrong = (a.clearValue + 1) % 256;
      expect((await refusal(s.island.connect(dave).confirmReveal(1n, wrong, a.checkSignaturesArgs.decryptionProof))).message).to.match(/KMSInvalidSigner/);
      expect((await refusal(s.island.connect(dave).confirmReveal(1n, b.clearValue, b.checkSignaturesArgs.decryptionProof))).message).to.match(
        /KMSInvalidSigner/,
      );
      expect((await s.island.roundOf(1n)).stage).to.equal(STAGE.RevealRequested);

      await expect(s.island.connect(dave).confirmReveal(1n, a.clearValue, a.checkSignaturesArgs.decryptionProof))
        .to.emit(s.island, "TreasureRevealed")
        .withArgs(1n, a.clearValue);
      expect(await roundState(s, 1n)).to.include({ stage: STAGE.Revealed, clearTreasure: BigInt(a.clearValue) });
      await expect(s.island.connect(dave).confirmReveal(1n, a.clearValue, a.checkSignaturesArgs.decryptionProof)).to.be.revertedWithCustomError(
        s.island,
        "NotRevealRequested",
      );
    });
  });

  describe("11. publish [I1.5, C9.3]", function () {
    it("reverts UnknownBook, NotPlayer for a stranger, NotRevealed while the round is open or only settled, and AlreadyPublished the second time", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      await expect(s.island.connect(alice).publish(UNKNOWN)).to.be.revertedWithCustomError(s.island, "UnknownBook");
      await expect(s.island.connect(dave).publish(book)).to.be.revertedWithCustomError(s.island, "NotPlayer");
      await expect(s.island.connect(alice).publish(book)).to.be.revertedWithCustomError(s.island, "NotRevealed");
      const won = await win(s, alice, book);
      await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      await expect(s.island.connect(alice).publish(book)).to.be.revertedWithCustomError(s.island, "NotRevealed");

      await requestReveal(s, dave, 1n);
      await expect(s.island.connect(alice).publish(book)).to.emit(s.island, "BookPublished").withArgs(book);
      expect((await s.island.bookOf(book)).published).to.equal(true);
      await expect(s.island.connect(alice).publish(book)).to.be.revertedWithCustomError(s.island, "AlreadyPublished");
    });

    it("opens exactly the digs made and the counted flag, for books with 0, 3 and 6 digs, and a book of the next round stays sealed", async function () {
      const s = await openStack(owner, [alice, bob, carol, dave]);
      const acl = await aclOf(s);
      const isPublic = (handle: string): Promise<boolean> => acl.getFunction("isAllowedForDecryption")(handle);
      const treasure = await treasureOf(s, 1n);
      const empty = await enter(s, alice, 4n * CUSDT);
      const three = await enter(s, bob);
      const six = await enter(s, carol);
      const threeSquares = [missOf(treasure), treasure ^ 0x01, treasure ^ 0x02];
      const sixSquares = [treasure ^ 0x03, treasure ^ 0x04, treasure ^ 0x10, treasure ^ 0x20, missOf(treasure), treasure];
      for (const square of threeSquares) await dig(s, bob, three, square);
      let last: Dig | undefined;
      for (const square of sixSquares) last = await dig(s, carol, six, square);
      const won = await markerProof(last!.marker);
      await mined(s.island.connect(dave).settle(six, 5, won.value, won.proof));
      const nextBook = await enter(s, dave);
      await dig(s, dave, nextBook, 0x00);
      await requestReveal(s, dave, 1n);

      for (const [player, bookId, squares, counted] of [
        [alice, empty, [] as number[], false],
        [bob, three, threeSquares, true],
        [carol, six, sixSquares, true],
      ] as const) {
        await mined(s.island.connect(player).publish(bookId));
        const h = await s.island.bookHandlesOf(bookId);
        expect((await fhevm.helpers.decryptPublicBool({ ebool: h.counted as Handle })) === counted, `book ${bookId} counted`).to.equal(true);
        for (let i = 0; i < 6; i++) {
          if (i >= squares.length) {
            expect([h.squares[i], h.clues[i]]).to.deep.equal([ethers.ZeroHash, ethers.ZeroHash]);
            continue;
          }
          expect([await isPublic(h.squares[i]!), await isPublic(h.clues[i]!)]).to.deep.equal([true, true]);
          expect(Number(await fhevm.helpers.decryptPublicUint8({ euint8: h.squares[i] as Handle }))).to.equal(squares[i]);
          expect(Number(await fhevm.helpers.decryptPublicUint8({ euint8: h.clues[i] as Handle }))).to.equal(referenceClue(treasure, squares[i]!));
        }
      }

      await expect(s.island.connect(dave).publish(nextBook)).to.be.revertedWithCustomError(s.island, "NotRevealed");
      const sealed = await s.island.bookHandlesOf(nextBook);
      expect([await isPublic(sealed.squares[0]!), await isPublic(sealed.clues[0]!), await isPublic(sealed.counted)]).to.deep.equal([false, false, false]);
      expect(await isPublic((await s.island.roundHandlesOf(2n)).treasure)).to.equal(false);
    });
  });

  describe("12. sponsor [I3.4]", function () {
    it("reverts BadAmount for 0 and for one unit above MAX_SPONSOR_PER_CALL, and NoOpenRound before the first round", async function () {
      const s = await openStack(owner, []);
      await expect(s.island.connect(dave).sponsor(0)).to.be.revertedWithCustomError(s.island, "BadAmount");
      await expect(s.island.connect(dave).sponsor(MAX_SPONSOR_PER_CALL + 1n)).to.be.revertedWithCustomError(s.island, "BadAmount");
      const closed = await deployStack(owner);
      await expect(closed.island.connect(dave).sponsor(CUSDT)).to.be.revertedWithCustomError(closed.island, "NoOpenRound");
    });

    it("reverts with the token's allowance error when the sponsor has not approved the island, and the pot does not move", async function () {
      const s = await openStack(owner, []);
      await mined(s.usdt.mint(dave.address, CUSDT));
      const pot = (await s.island.roundHandlesOf(1n)).pot;
      await expect(s.island.connect(dave).sponsor(CUSDT)).to.be.revertedWithCustomError(s.usdt, "ERC20InsufficientAllowance");
      expect((await s.island.roundHandlesOf(1n)).pot).to.equal(pot);
    });

    it("raises the pot and the island's cUSDT by exactly the amount, emits Sponsored with a pot anyone can read, up to the cap and while paused", async function () {
      const s = await openStack(owner, [alice]);
      await enter(s, alice);
      const amounts = [CUSDT, 20n * CUSDT, MAX_SPONSOR_PER_CALL];
      let pot = POT_SHARE;
      for (const [i, amount] of amounts.entries()) {
        if (i === 2) await mined(s.island.connect(owner).pause());
        await mined(s.usdt.mint(dave.address, amount));
        await mined(s.usdt.connect(dave).approve(s.islandAddress, amount));
        const receipt = await mined(s.island.connect(dave).sponsor(amount));
        pot += amount;
        const sponsored = islandEvents(s, receipt, "Sponsored")[0]!;
        const handle = (await s.island.roundHandlesOf(1n)).pot;
        expect(sponsored.args.toArray()).to.deep.equal([1n, dave.address, amount, handle]);
        expect(BigInt((await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: handle as Handle })).clearValue)).to.equal(pot);
        expect(await nextPotOf(s)).to.equal(NEXT_SHARE);
        await expectConserved(s);
      }
      expect(await s.usdt.balanceOf(s.islandAddress)).to.equal(0n);
    });

    it("cUSDT that reaches the island any other way does not raise a pot, and nobody can take it", async function () {
      const s = await openStack(owner, [alice, bob]);
      const book = await enter(s, alice);
      const stray = 7n * CUSDT;
      const input = await fhevm.helpers.encryptUint64({ value: stray, contractAddress: s.cusdtAddress, userAddress: bob.address });
      await mined(s.cusdt.connect(bob)["confidentialTransfer(address,bytes32,bytes)"](s.islandAddress, input.externalEuint64, input.inputProof));
      expect([await potOf(s, 1n), await nextPotOf(s)]).to.deep.equal([POT_SHARE, NEXT_SHARE]);
      await expectConserved(s, [], stray);

      const won = await win(s, alice, book);
      await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      expect(await balanceOf(s, alice)).to.equal(OUTFIT - FEE + POT_SHARE);
      await expectConserved(s, [], stray);
    });
  });

  describe("13. owner [I3.5]", function () {
    it("only the owner may pause and unpause; each emits its event and refuses a repeat", async function () {
      const s = await openStack(owner, []);
      await expect(s.island.connect(dave).pause()).to.be.revertedWithCustomError(s.island, "OwnableUnauthorizedAccount");
      await expect(s.island.connect(owner).pause()).to.emit(s.island, "Paused").withArgs(owner.address);
      await expect(s.island.connect(owner).pause()).to.be.revertedWithCustomError(s.island, "EnforcedPause");
      await expect(s.island.connect(dave).unpause()).to.be.revertedWithCustomError(s.island, "OwnableUnauthorizedAccount");
      await expect(s.island.connect(owner).unpause()).to.emit(s.island, "Unpaused").withArgs(owner.address);
      await expect(s.island.connect(owner).unpause()).to.be.revertedWithCustomError(s.island, "ExpectedPause");
    });

    it("while paused a new book reverts EnforcedPause and moves no money; dig, settle, claimPayout, reveal and publish all work; the settle opens no round, so sponsor has none to add to, until anyone opens one after the unpause", async function () {
      const blocking = await deployBlocking();
      const s = await openStack(owner, [alice, bob], blocking);
      const book = await enter(s, alice);
      await mined(s.island.connect(owner).pause());

      const before = await balanceOf(s, bob);
      await expect(sendFee(s, bob, FEE)).to.be.revertedWithCustomError(s.island, "EnforcedPause");
      expect(await balanceOf(s, bob)).to.equal(before);

      const won = await win(s, alice, book);
      await mined(blocking.connect(owner).setBlocked(alice.address, true));
      const settled = await mined(s.island.connect(dave).settle(book, 0, won.value, won.proof));
      expect(islandEvents(s, settled, "RoundOpened")).to.deep.equal([]);
      expect([await s.island.openRoundId(), await s.island.roundCount()]).to.deep.equal([0n, 1n]);
      expect((await s.island.roundOf(1n)).payoutPending).to.equal(true);
      await expect(s.island.connect(dave).openRound()).to.be.revertedWithCustomError(s.island, "EnforcedPause");
      await expect(s.island.connect(dave).sponsor(CUSDT)).to.be.revertedWithCustomError(s.island, "NoOpenRound");
      await expectConserved(s, [1n]);

      await mined(blocking.connect(owner).setBlocked(alice.address, false));
      await expect(s.island.connect(dave).claimPayout(1n)).to.emit(s.island, "PayoutClaimed");
      const treasureHandle = await requestReveal(s, dave, 1n);
      const opened = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: treasureHandle });
      await mined(s.island.connect(dave).confirmReveal(1n, opened.clearValue, opened.checkSignaturesArgs.decryptionProof));
      await mined(s.island.connect(alice).publish(book));

      await mined(s.island.connect(owner).unpause());
      await expect(s.island.connect(dave).openRound()).to.emit(s.island, "RoundOpened");
      expect([await s.island.openRoundId(), await potOf(s, 2n), await nextPotOf(s)]).to.deep.equal([2n, NEXT_SHARE, 0n]);
      expect(await enter(s, bob)).to.equal(2n);
      await expectConserved(s);
    });

    it("rescueERC20 is owner only, refuses the zero recipient, returns a stray ERC-20 with ERC20Rescued, and cannot move cUSDT", async function () {
      const s = await openStack(owner, [alice]);
      await enter(s, alice);
      const stray = await ethers.deployContract("TestUSDT");
      await mined(stray.mint(s.islandAddress, 9n * CUSDT));
      await expect(s.island.connect(dave).rescueERC20(stray, dave.address, CUSDT)).to.be.revertedWithCustomError(s.island, "OwnableUnauthorizedAccount");
      await expect(s.island.connect(owner).rescueERC20(stray, ethers.ZeroAddress, CUSDT)).to.be.revertedWithCustomError(s.island, "ZeroRecipient");
      await expect(s.island.connect(owner).rescueERC20(s.cusdt, owner.address, 1)).to.be.revertedWithCustomError(s.island, "CusdtNotRescuable");
      await expect(s.island.connect(owner).rescueERC20(stray, erin.address, 9n * CUSDT))
        .to.emit(s.island, "ERC20Rescued")
        .withArgs(await stray.getAddress(), erin.address, 9n * CUSDT);
      expect(await stray.balanceOf(erin.address)).to.equal(9n * CUSDT);
      expect(await heldBy(s, s.islandAddress)).to.equal(FEE);
    });

    it("ownership moves in two steps: nothing changes until the pending owner accepts, and only they can", async function () {
      const s = await openStack(owner, []);
      await expect(s.island.connect(dave).transferOwnership(dave.address)).to.be.revertedWithCustomError(s.island, "OwnableUnauthorizedAccount");
      await mined(s.island.connect(owner).transferOwnership(erin.address));
      expect([await s.island.owner(), await s.island.pendingOwner()]).to.deep.equal([owner.address, erin.address]);
      await expect(s.island.connect(erin).pause()).to.be.revertedWithCustomError(s.island, "OwnableUnauthorizedAccount");
      await expect(s.island.connect(dave).acceptOwnership()).to.be.revertedWithCustomError(s.island, "OwnableUnauthorizedAccount");
      await mined(s.island.connect(erin).acceptOwnership());
      expect([await s.island.owner(), await s.island.pendingOwner()]).to.deep.equal([erin.address, ethers.ZeroAddress]);
      await expect(s.island.connect(owner).pause()).to.be.revertedWithCustomError(s.island, "OwnableUnauthorizedAccount");
      await mined(s.island.connect(erin).pause());
    });

    it("the owner's only powers are pause, unpause, rescueERC20 and ownership; nothing withdraws a pot", async function () {
      const s = await deployStack(owner);
      const writes: string[] = [];
      s.island.interface.forEachFunction((f) => {
        if (f.stateMutability !== "view" && f.stateMutability !== "pure") writes.push(f.name);
      });
      expect(writes.sort()).to.deep.equal(
        [
          "acceptOwnership",
          "claimPayout",
          "confirmReveal",
          "dig",
          "onConfidentialTransferReceived",
          "openRound",
          "pause",
          "publish",
          "requestReveal",
          "rescueERC20",
          "settle",
          "sponsor",
          "transferOwnership",
          "unpause",
        ].sort(),
      );
      for (const caller of [owner, dave]) {
        await expect(s.island.connect(caller).renounceOwnership()).to.be.revertedWithCustomError(s.island, "RenounceDisabled");
      }
      expect(await s.island.owner()).to.equal(owner.address);
    });
  });

  describe("14. views [C1.4, C4.1]", function () {
    it("roundOf and roundHandlesOf revert UnknownRound for id 0 and for the next id; bookOf and bookHandlesOf revert UnknownBook the same way", async function () {
      const s = await openStack(owner, [alice]);
      await enter(s, alice);
      for (const id of [0n, 2n]) {
        await expect(s.island.roundOf(id)).to.be.revertedWithCustomError(s.island, "UnknownRound");
        await expect(s.island.roundHandlesOf(id)).to.be.revertedWithCustomError(s.island, "UnknownRound");
        await expect(s.island.bookOf(id)).to.be.revertedWithCustomError(s.island, "UnknownBook");
        await expect(s.island.bookHandlesOf(id)).to.be.revertedWithCustomError(s.island, "UnknownBook");
      }
    });

    it("bookOf follows a book through its digs and its publication, and stays readable after its round closes", async function () {
      const s = await openStack(owner, [alice]);
      const book = await enter(s, alice);
      expect(await bookState(s, book)).to.deep.equal([alice.address, 1n, 0n, false]);
      const won = await win(s, alice, book);
      expect(await bookState(s, book)).to.deep.equal([alice.address, 1n, 1n, false]);
      await mined(s.island.connect(alice).settle(book, 0, won.value, won.proof));
      await requestReveal(s, dave, 1n);
      await mined(s.island.connect(alice).publish(book));
      expect(await bookState(s, book)).to.deep.equal([alice.address, 1n, 1n, true]);
    });

    it("clueOf matches the JS reference on 1,024 seeded pairs and on every corner pair", async function () {
      const s = await deployStack(owner);
      const next = seeded(20261125);
      const pairs: [number, number][] = [];
      for (let i = 0; i < 1_024; i++) pairs.push([Math.floor(next() * 256), Math.floor(next() * 256)]);
      const corners = [0x00, 0x0f, 0xf0, 0xff];
      for (const a of corners) for (const b of corners) pairs.push([a, b]);
      for (const [treasure, square] of pairs) {
        expect(Number(await s.island.clueOf(treasure, square)), `clueOf(${treasure}, ${square})`).to.equal(referenceClue(treasure, square));
      }
    });
  });

  describe("15. conservation over three rounds [I3.1]", function () {
    it("after every move the island holds exactly the open pot, the next pot and the pots won and not yet paid", async function () {
      const blocking = await deployBlocking();
      const s = await openStack(owner, [alice, bob, carol], blocking);
      const unpaid: bigint[] = [];
      const check = () => expectConserved(s, unpaid);
      await check();

      const a1 = await enter(s, alice);
      await check();
      await enter(s, bob, 4n * CUSDT);
      await check();
      await enter(s, bob);
      await check();
      await mined(s.usdt.mint(dave.address, 12n * CUSDT));
      await mined(s.usdt.connect(dave).approve(s.islandAddress, 12n * CUSDT));
      await mined(s.island.connect(dave).sponsor(12n * CUSDT));
      await check();
      const won1 = await win(s, alice, a1);
      await enter(s, carol);
      await check();
      await mined(blocking.connect(owner).setBlocked(alice.address, true));
      await mined(s.island.connect(dave).settle(a1, 0, won1.value, won1.proof));
      unpaid.push(1n);
      await check();
      expect(await potOf(s, 1n)).to.equal(2n * POT_SHARE + 12n * CUSDT);
      expect(await potOf(s, 2n)).to.equal(2n * NEXT_SHARE);

      const b2 = await enter(s, bob);
      await check();
      const won2 = await win(s, bob, b2);
      await mined(s.island.connect(bob).settle(b2, 0, won2.value, won2.proof));
      await check();
      expect(await balanceOf(s, bob)).to.equal(OUTFIT - 2n * FEE + 2n * NEXT_SHARE + POT_SHARE);

      await mined(blocking.connect(owner).setBlocked(alice.address, false));
      await mined(s.island.connect(carol).claimPayout(1n));
      unpaid.pop();
      await check();
      expect(await potOf(s, 3n)).to.equal(NEXT_SHARE);
      expect(await heldBy(s, s.islandAddress)).to.equal(NEXT_SHARE);
    });
  });
});

/** Like requestReveal, for a round whose delay may already have passed. */
async function requestRevealNow(s: Stack, caller: Signer, roundId: bigint): Promise<Handle> {
  const due = Number((await s.island.roundOf(roundId)).settleBlock) + REVEAL_DELAY - 1;
  if ((await ethers.provider.getBlockNumber()) < due) await mineTo(due);
  await mined(s.island.connect(caller).requestReveal(roundId));
  return (await s.island.roundHandlesOf(roundId)).treasure as Handle;
}
