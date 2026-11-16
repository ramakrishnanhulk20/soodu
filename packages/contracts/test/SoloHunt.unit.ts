// Does NOT cover: Sepolia, Zama's real cUSDT, relayer or key holders; one-transaction use of the found flag (no contract can read its handle from storage inside the transaction; the fork suite covers found at start); compute limits other than the mock's per-transaction meter refusing the payment at finish (the depth limit, a block cap, Sepolia's real meter); gas cost or the public shape of a transaction (M3c); random sequences and invariants (the Foundry suite); reorgs.
import { readFile } from "node:fs/promises";
import { expect } from "chai";
import { artifacts, network, solidity } from "hardhat";
import type { SolidityBuildInfo } from "hardhat/types/solidity";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type { HookCaller, Outfitter, SoloHunt, TestCusdt, TestCusdtBlocking, TestUSDT } from "../types/ethers-contracts/index.js";

const { ethers, fhevm } = await network.create();

const DIG_WINDOW = 50;
const REVEAL_DELAY = 96;
const CUSDT = 1_000_000n;
const FEE = 5n * CUSDT;
const OUTFIT = 100n * CUSDT;
const MAX_PRIZE = 100n * CUSDT;
const PRIZES = [100n, 25n, 10n, 6n, 3n, 1n].map((whole) => whole * CUSDT);
const MAX_FUND_PER_CALL = 100_000n * CUSDT;
/** The lifetime deposit cap the game used to have, which let free starts use the bank up for good. */
const TEN_MILLION = 10_000_000n * CUSDT;
const UNPAID_CLUE = 7;
const STAGE = { None: 0n, Live: 1n, Finished: 2n, RevealRequested: 3n, Revealed: 4n };
/** `_hunts` follows Ownable's owner and Ownable2Step's pending owner. `foundOf` checks this against the views. */
const HUNTS_SLOT = 2n;
/** A fixed gas limit skips the estimate, so a failing transaction is still mined, in the very next block. */
const NEXT_BLOCK = { gasLimit: 5_000_000 };
const UNKNOWN_HUNT = 999n;

type Handle = `0x${string}`;
type Signer = HardhatEthersSigner;
type Log = { address: string; topics: readonly string[]; data: string };
type Receipt = { blockNumber: number; logs: readonly Log[] };
type Stack = {
  usdt: TestUSDT;
  cusdt: TestCusdt;
  game: SoloHunt;
  outfitter: Outfitter;
  usdtAddress: string;
  cusdtAddress: string;
  gameAddress: string;
};
type HookStack = { usdt: TestUSDT; hook: HookCaller; game: SoloHunt; gameAddress: string };
type Party = { name: string; address: string };

async function deployStack(owner: Signer, blocking?: TestCusdtBlocking): Promise<Stack> {
  const cusdt = blocking
    ? await ethers.getContractAt("TestCusdt", await blocking.getAddress())
    : await ethers.deployContract("TestCusdt", [await (await ethers.deployContract("TestUSDT")).getAddress()]);
  const usdt = await ethers.getContractAt("TestUSDT", await cusdt.underlying());
  const game = await ethers.deployContract("SoloHunt", [cusdt, usdt, DIG_WINDOW, REVEAL_DELAY, owner.address]);
  const outfitter = await ethers.deployContract("Outfitter", [usdt, cusdt, game]);
  return {
    usdt,
    cusdt,
    game,
    outfitter,
    usdtAddress: await usdt.getAddress(),
    cusdtAddress: await cusdt.getAddress(),
    gameAddress: await game.getAddress(),
  };
}

/** A stack whose bank holds 100,000 cUSDT (1,000 hunts) and whose `players` hold 100 cUSDT each. */
async function readyStack(owner: Signer, players: Signer[], blocking?: TestCusdtBlocking): Promise<Stack> {
  const s = await deployStack(owner, blocking);
  await mined(s.outfitter.connect(owner).fundBank());
  for (const player of players) await mined(s.outfitter.connect(player).outfit());
  return s;
}

async function deployBlocking(): Promise<TestCusdtBlocking> {
  return ethers.deployContract("TestCusdtBlocking", [await (await ethers.deployContract("TestUSDT")).getAddress()]);
}

/** A game paid in HookCaller, with a bank that covers `hunts` largest prizes. */
async function deployHookStack(owner: Signer, hunts: bigint): Promise<HookStack> {
  const usdt = await ethers.deployContract("TestUSDT");
  const hook = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 6, 1]);
  const game = await ethers.deployContract("SoloHunt", [hook, usdt, DIG_WINDOW, REVEAL_DELAY, owner.address]);
  if (hunts > 0n) {
    await mined(usdt.mint(owner.address, hunts * MAX_PRIZE));
    await mined(usdt.connect(owner).approve(game, hunts * MAX_PRIZE));
    await mined(game.connect(owner).fund(hunts * MAX_PRIZE));
  }
  return { usdt, hook, game, gameAddress: await game.getAddress() };
}

function callHook(h: HookStack, operator: string, from: string, amount = FEE, data = "0x") {
  return h.hook.callHook(h.gameAddress, operator, from, amount, data);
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
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](s.gameAddress, input.externalEuint64, input.inputProof, "0x");
}

async function start(s: Stack, player: Signer, amount = FEE): Promise<bigint> {
  const huntId = (await s.game.huntCount()) + 1n;
  await expect(sendFee(s, player, amount)).to.emit(s.game, "HuntStarted").withArgs(huntId, player.address);
  expect(await s.game.liveHuntOf(player.address)).to.equal(huntId);
  return huntId;
}

async function digInput(s: Stack, player: Signer, square: number) {
  return fhevm.helpers.encryptUint8({ value: square, contractAddress: s.gameAddress, userAddress: player.address });
}

function gameEvents(s: Stack, receipt: Receipt, name: string) {
  return receipt.logs
    .filter((log) => log.address === s.gameAddress)
    .map((log) => s.game.interface.parseLog(log))
    .filter((event) => event?.name === name);
}

async function dig(s: Stack, player: Signer, huntId: bigint, square: number): Promise<{ clue: Handle; index: bigint; receipt: Receipt }> {
  const input = await digInput(s, player, square);
  const receipt = await mined(s.game.connect(player).dig(huntId, input.externalEuint8, input.inputProof));
  const dug = gameEvents(s, receipt, "Dug");
  expect(dug.length).to.equal(1);
  return { clue: dug[0]!.args.clue as Handle, index: dug[0]!.args.digIndex as bigint, receipt };
}

async function openClue(s: Stack, player: Signer, clue: Handle): Promise<number> {
  return fhevm.helpers.decryptUint8({ euint8: clue, contractAddress: s.gameAddress, userAddress: player.address });
}

async function treasureOf(s: Stack, huntId: bigint): Promise<number> {
  return fhevm.cleartextDb.readUint8({ euint8: (await s.game.handlesOf(huntId)).treasure as Handle });
}

/** Flipping every bit lands on the mirrored square, at least 2 steps away, so it is never the treasure. */
function missOf(treasure: number): number {
  return treasure ^ 0xff;
}

async function winningsOf(s: Stack, huntId: bigint): Promise<bigint> {
  return fhevm.cleartextDb.readUint64({ euint64: (await s.game.handlesOf(huntId)).winnings as Handle });
}

/** The `found` handle, which no view returns, read from storage after checking the layout against the views. */
async function foundOf(s: Stack, huntId: bigint): Promise<Handle> {
  const base = BigInt(ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "uint256"], [huntId, HUNTS_SLOT])));
  const read = (offset: bigint) => ethers.provider.getStorage(s.gameAddress, base + offset);
  const h = await s.game.handlesOf(huntId);
  expect([await read(2n), await read(3n), await read(5n)]).to.deep.equal([h.treasure, h.paid, h.winnings]);
  return (await read(4n)) as Handle;
}

type StorageEntry = { label: string; slot: string; offset: number; type: string };

/**
 * The slot of one of SoloHunt's full-word uint256 variables, from solc's storage layout for the build
 * Hardhat ran. Hardhat's build info does not ask solc for the layout, so its exact input is compiled
 * again asking only for that.
 */
async function slotOf(label: string): Promise<string> {
  const artifact = await artifacts.readArtifact("SoloHunt");
  const buildInfoId = await artifacts.getBuildInfoId("SoloHunt");
  const buildInfoPath = buildInfoId === undefined ? undefined : await artifacts.getBuildInfoPath(buildInfoId);
  const source = artifact.inputSourceName;
  if (buildInfoPath === undefined || source === undefined) throw new Error("no build info for SoloHunt; compile first");
  const buildInfo = JSON.parse(await readFile(buildInfoPath, "utf8")) as SolidityBuildInfo;
  const outputSelection = { [source]: { SoloHunt: ["storageLayout"] } };
  const input = { ...buildInfo.input, settings: { ...buildInfo.input.settings, outputSelection } };
  const output = await solidity.compileBuildInfo({ ...buildInfo, input }, { quiet: true });
  const contract = output.contracts?.[source]?.SoloHunt as { storageLayout?: { storage: StorageEntry[] } } | undefined;
  const matches = (contract?.storageLayout?.storage ?? []).filter((entry) => entry.label === label);
  expect(matches.length, `storage entries labelled ${label}`).to.equal(1);
  expect([matches[0]!.type, matches[0]!.offset]).to.deep.equal(["t_uint256", 0]);
  return ethers.toQuantity(BigInt(matches[0]!.slot));
}

async function setWord(address: string, slot: string, value: bigint): Promise<void> {
  await ethers.provider.send("hardhat_setStorageAt", [address, slot, ethers.toBeHex(value, 32)]);
}

async function stateOf(s: Stack, huntId: bigint) {
  const h = await s.game.huntOf(huntId);
  return {
    player: h.player,
    stage: h.stage,
    digs: h.digs,
    startBlock: h.startBlock,
    finishBlock: h.finishBlock,
    payoutPending: h.payoutPending,
    published: h.published,
    clearTreasure: h.clearTreasure,
  };
}

async function startBlockOf(s: Stack, huntId: bigint): Promise<number> {
  return Number((await s.game.huntOf(huntId)).startBlock);
}

/** Mines empty blocks until the latest block is `target`. */
async function mineTo(target: number): Promise<void> {
  const latest = await ethers.provider.getBlockNumber();
  if (target <= latest) throw new Error(`already at block ${latest}, cannot mine to ${target}`);
  await ethers.provider.send("hardhat_mine", [`0x${(target - latest).toString(16)}`]);
  expect(await ethers.provider.getBlockNumber()).to.equal(target);
}

/** Finishes the hunt, waits out the reveal delay, requests the reveal and returns the treasure handle. */
async function finishAndRequestReveal(s: Stack, player: Signer, huntId: bigint): Promise<Handle> {
  const finished = await mined(s.game.connect(player).finish(huntId));
  await mineTo(finished.blockNumber + REVEAL_DELAY - 1);
  await mined(s.game.connect(player).requestReveal(huntId));
  return (await s.game.handlesOf(huntId)).treasure as Handle;
}

type FinishOutcome = "paid" | "deferred" | "PayoutOutOfGas" | "other";

/** Tries `finish` with exactly `gas` and undoes it, so the same hunt can be tried again. */
async function finishOutcome(s: Stack, caller: Signer, huntId: bigint, gas: bigint): Promise<FinishOutcome> {
  const snapshot = await ethers.provider.send("evm_snapshot", []);
  let outcome: FinishOutcome;
  try {
    const receipt = await mined(s.game.connect(caller).finish(huntId, { gasLimit: gas }));
    outcome = gameEvents(s, receipt, "HuntFinished")[0]!.args.payoutDeferred ? "deferred" : "paid";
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
  const { ACLAddress } = await fhevm.getCoprocessorConfig(s.gameAddress);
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

async function grantMap(s: Stack, acl: Acl, huntId: bigint, parties: Party[]): Promise<Record<string, string[]>> {
  const h = await s.game.handlesOf(huntId);
  const entries: [string, string][] = [
    ["treasure", h.treasure],
    ["paid", h.paid],
    ["found", await foundOf(s, huntId)],
    ["winnings", h.winnings],
  ];
  h.squares.forEach((square, i) => square !== ethers.ZeroHash && entries.push([`square ${i}`, square]));
  h.clues.forEach((clue, i) => clue !== ethers.ZeroHash && entries.push([`clue ${i}`, clue]));
  const map: Record<string, string[]> = {};
  for (const [label, handle] of entries) map[label] = await whoMayOpen(acl, handle, parties);
  return map;
}

function expectedGrants(digs: number, publicLabels: string[]): Record<string, string[]> {
  const map: Record<string, string[]> = { treasure: ["game"], paid: ["game"], found: ["game"], winnings: ["game"] };
  for (let i = 0; i < digs; i++) {
    map[`square ${i}`] = ["game"];
    map[`clue ${i}`] = ["player", "game"];
  }
  for (const label of publicLabels) map[label] = [...map[label]!, "public"];
  return map;
}

/** Every grant and every public opening Zama's access list recorded in one transaction. */
function aclLogs(acl: Acl, receipt: Receipt) {
  const grants: { caller: string; account: string; handle: string }[] = [];
  const published: string[] = [];
  const aclAddress = ethers.getAddress(acl.target as string);
  for (const log of receipt.logs) {
    if (ethers.getAddress(log.address) !== aclAddress) continue;
    const event = acl.interface.parseLog(log);
    if (event?.name === "Allowed") {
      grants.push({ caller: event.args.caller, account: event.args.account, handle: String(event.args.handle).toLowerCase() });
    }
    if (event?.name === "AllowedForDecryption") published.push(...event.args.handlesList.map((h: string) => h.toLowerCase()));
  }
  return { grants, published };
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

describe("SoloHunt unit", function () {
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
    it("deploys with valid arguments, records them, and starts empty with the spec's constants", async function () {
      const s = await deployStack(owner);
      expect(await s.game.cusdt()).to.equal(s.cusdtAddress);
      expect(await s.game.usdt()).to.equal(s.usdtAddress);
      expect([await s.game.digWindow(), await s.game.revealDelay()]).to.deep.equal([BigInt(DIG_WINDOW), BigInt(REVEAL_DELAY)]);
      expect([await s.game.owner(), await s.game.pendingOwner()]).to.deep.equal([owner.address, ethers.ZeroAddress]);
      expect(await s.game.paused()).to.equal(false);
      expect([await s.game.huntCount(), await s.game.depositsTotal(), await s.game.capacityLeft()]).to.deep.equal([0n, 0n, 0n]);
      expect([
        await s.game.ENTRY_FEE(),
        await s.game.MAX_PRIZE(),
        await s.game.SHOVELS(),
        await s.game.UNPAID_CLUE(),
        await s.game.MIN_REVEAL_DELAY(),
        await s.game.MIN_DIG_WINDOW(),
        await s.game.MAX_DIG_WINDOW(),
        await s.game.MAX_FUND_PER_CALL(),
      ]).to.deep.equal([FEE, MAX_PRIZE, 6n, BigInt(UNPAID_CLUE), 96n, 50n, 7_200n, MAX_FUND_PER_CALL]);
      const functions: string[] = [];
      s.game.interface.forEachFunction((f) => functions.push(f.name));
      expect(functions).to.not.include("MAX_DEPOSITS_TOTAL");
    });

    it("refuses a cUSDT that wraps a different token (WrongUnderlying)", async function () {
      const s = await deployStack(owner);
      const other = await ethers.deployContract("TestUSDT");
      const factory = await ethers.getContractFactory("SoloHunt");
      await expect(factory.deploy(s.cusdt, other, DIG_WINDOW, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(
        factory,
        "WrongUnderlying",
      );
    });

    it("refuses a plain token or a cUSDT without 6 decimals (WrongDecimals), and a wrap rate other than 1 (WrongRate)", async function () {
      const usdt = await ethers.deployContract("TestUSDT");
      const factory = await ethers.getContractFactory("SoloHunt");

      const plain18 = await ethers.deployContract("HookCaller", [ethers.ZeroAddress, 18, 1]);
      const overPlain18 = await ethers.deployContract("HookCaller", [await plain18.getAddress(), 6, 1]);
      await expect(factory.deploy(overPlain18, plain18, DIG_WINDOW, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(
        factory,
        "WrongDecimals",
      );

      const wrapper18 = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 18, 1]);
      await expect(factory.deploy(wrapper18, usdt, DIG_WINDOW, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(
        factory,
        "WrongDecimals",
      );

      const rate1000 = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 6, 1000]);
      await expect(factory.deploy(rate1000, usdt, DIG_WINDOW, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(
        factory,
        "WrongRate",
      );

      const fine = await ethers.deployContract("HookCaller", [await usdt.getAddress(), 6, 1]);
      await (await factory.deploy(fine, usdt, DIG_WINDOW, REVEAL_DELAY, owner.address)).waitForDeployment();
    });

    it("refuses a dig window outside 50 to 7,200 blocks and accepts both ends (BadDigWindow)", async function () {
      const s = await deployStack(owner);
      const factory = await ethers.getContractFactory("SoloHunt");
      for (const window of [49, 7_201]) {
        await expect(factory.deploy(s.cusdt, s.usdt, window, REVEAL_DELAY, owner.address)).to.be.revertedWithCustomError(
          factory,
          "BadDigWindow",
        );
      }
      for (const window of [50, 7_200]) {
        const game = await (await factory.deploy(s.cusdt, s.usdt, window, REVEAL_DELAY, owner.address)).waitForDeployment();
        expect(await game.digWindow()).to.equal(BigInt(window));
      }
    });

    it("refuses a reveal delay under 96 blocks and accepts 96 (RevealDelayTooShort) [C1.5]", async function () {
      const s = await deployStack(owner);
      const factory = await ethers.getContractFactory("SoloHunt");
      await expect(factory.deploy(s.cusdt, s.usdt, DIG_WINDOW, 95, owner.address)).to.be.revertedWithCustomError(
        factory,
        "RevealDelayTooShort",
      );
      const game = await (await factory.deploy(s.cusdt, s.usdt, DIG_WINDOW, 96, owner.address)).waitForDeployment();
      expect(await game.revealDelay()).to.equal(96n);
    });

    it("refuses the zero owner (OwnableInvalidOwner)", async function () {
      const s = await deployStack(owner);
      const factory = await ethers.getContractFactory("SoloHunt");
      await expect(factory.deploy(s.cusdt, s.usdt, DIG_WINDOW, REVEAL_DELAY, ethers.ZeroAddress))
        .to.be.revertedWithCustomError(factory, "OwnableInvalidOwner")
        .withArgs(ethers.ZeroAddress);
    });

    it("Outfitter refuses a cUSDT over another token (WrongUnderlying) and a game paid in another cUSDT (WrongGame)", async function () {
      const s = await deployStack(owner);
      const factory = await ethers.getContractFactory("Outfitter");
      const other = await ethers.deployContract("TestUSDT");
      await expect(factory.deploy(other, s.cusdt, s.game)).to.be.revertedWithCustomError(factory, "WrongUnderlying");
      const secondCusdt = await ethers.deployContract("TestCusdt", [s.usdt]);
      await expect(factory.deploy(s.usdt, secondCusdt, s.game)).to.be.revertedWithCustomError(factory, "WrongGame");
    });
  });

  describe("2. hook guards [C3.6]", function () {
    it("NotToken: a stranger calling the hook of a cUSDT game directly, or a fake token calling it", async function () {
      const s = await readyStack(owner, []);
      await expect(
        s.game.connect(dave).onConfidentialTransferReceived(dave.address, dave.address, ethers.id("any handle"), "0x"),
      ).to.be.revertedWithCustomError(s.game, "NotToken");
      const fake = await ethers.deployContract("HookCaller", [s.usdtAddress, 6, 1]);
      await expect(fake.callHook(s.gameAddress, alice.address, alice.address, FEE, "0x")).to.be.revertedWithCustomError(
        s.game,
        "NotToken",
      );
      expect(await s.game.huntCount()).to.equal(0n);
    });

    it("OperatorNotAllowed: operator unlike from, from the fake token and through a real cUSDT operator", async function () {
      const h = await deployHookStack(owner, 10n);
      await expect(callHook(h, bob.address, alice.address)).to.be.revertedWithCustomError(h.game, "OperatorNotAllowed");

      const s = await readyStack(owner, [alice]);
      const until = (await ethers.provider.getBlock("latest"))!.timestamp + 3_600;
      await mined(s.cusdt.connect(alice).setOperator(bob.address, until));
      const input = await fhevm.helpers.encryptUint64({ value: FEE, contractAddress: s.cusdtAddress, userAddress: bob.address });
      const before = await balanceOf(s, alice);
      await expect(
        s.cusdt
          .connect(bob)
          ["confidentialTransferFromAndCall(address,address,bytes32,bytes,bytes)"](
            alice.address,
            s.gameAddress,
            input.externalEuint64,
            input.inputProof,
            "0x",
          ),
      ).to.be.revertedWithCustomError(s.game, "OperatorNotAllowed");
      expect(await balanceOf(s, alice)).to.equal(before);
      expect(await s.game.huntCount()).to.equal(0n);
    });

    it("BadPlayer: from is the zero address or the game itself", async function () {
      const h = await deployHookStack(owner, 10n);
      await expect(callHook(h, ethers.ZeroAddress, ethers.ZeroAddress)).to.be.revertedWithCustomError(h.game, "BadPlayer");
      await expect(callHook(h, h.gameAddress, h.gameAddress)).to.be.revertedWithCustomError(h.game, "BadPlayer");
    });

    it("DataNotEmpty: any data at all", async function () {
      const h = await deployHookStack(owner, 10n);
      await expect(callHook(h, alice.address, alice.address, FEE, "0x00")).to.be.revertedWithCustomError(h.game, "DataNotEmpty");
    });

    it("EnforcedPause: while the owner has paused the game", async function () {
      const h = await deployHookStack(owner, 10n);
      await mined(h.game.connect(owner).pause());
      await expect(callHook(h, alice.address, alice.address)).to.be.revertedWithCustomError(h.game, "EnforcedPause");
    });

    it("HuntAlreadyLive: a second start while the first hunt is live", async function () {
      const h = await deployHookStack(owner, 10n);
      await expect(callHook(h, alice.address, alice.address)).to.emit(h.game, "HuntStarted").withArgs(1n, alice.address);
      await expect(callHook(h, alice.address, alice.address)).to.be.revertedWithCustomError(h.game, "HuntAlreadyLive");
      expect(await h.game.huntCount()).to.equal(1n);
    });

    it("BankFull: an unfunded bank, and a bank whose deposits cover no more hunts [C5.3]", async function () {
      const empty = await deployHookStack(owner, 0n);
      await expect(callHook(empty, alice.address, alice.address)).to.be.revertedWithCustomError(empty.game, "BankFull");

      const h = await deployHookStack(owner, 2n);
      await mined(callHook(h, alice.address, alice.address));
      expect(await h.game.capacityLeft()).to.equal(1n);
      await mined(callHook(h, bob.address, bob.address));
      expect(await h.game.capacityLeft()).to.equal(0n);
      await expect(callHook(h, carol.address, carol.address)).to.be.revertedWithCustomError(h.game, "BankFull");
    });

    it("checks run in the documented order: a call failing two checks gets the earlier error", async function () {
      const h = await deployHookStack(owner, 1n);
      await mined(callHook(h, alice.address, alice.address));

      await expect(callHook(h, alice.address, alice.address)).to.be.revertedWithCustomError(h.game, "HuntAlreadyLive");
      await expect(callHook(h, bob.address, bob.address)).to.be.revertedWithCustomError(h.game, "BankFull");

      await mined(h.game.connect(owner).pause());
      await expect(callHook(h, alice.address, alice.address)).to.be.revertedWithCustomError(h.game, "EnforcedPause");
      await expect(callHook(h, alice.address, alice.address, FEE, "0x00")).to.be.revertedWithCustomError(h.game, "DataNotEmpty");
      await expect(callHook(h, ethers.ZeroAddress, ethers.ZeroAddress, FEE, "0x00")).to.be.revertedWithCustomError(
        h.game,
        "BadPlayer",
      );
      await expect(callHook(h, alice.address, ethers.ZeroAddress, FEE, "0x00")).to.be.revertedWithCustomError(
        h.game,
        "OperatorNotAllowed",
      );
      await expect(
        h.game.connect(dave).onConfidentialTransferReceived(alice.address, ethers.ZeroAddress, ethers.id("any handle"), "0x00"),
      ).to.be.revertedWithCustomError(h.game, "NotToken");
    });

    it("[C3.5] the hook returns the very handle it stores as paid: true for exactly 5 cUSDT, false for 4 and 6", async function () {
      const h = await deployHookStack(owner, 10n);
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
        const huntId = await h.game.liveHuntOf(player.address);
        const paid = (await h.game.handlesOf(huntId)).paid;
        expect(answered?.args.answer).to.equal(paid);
        expect(await fhevm.cleartextDb.readBool({ ebool: paid as Handle })).to.equal(amount === FEE);
      }
    });
  });

  describe("3. start through cUSDT transfer-and-call [C3.5]", function () {
    it("keeps exactly the 5 cUSDT fee, refunds 0, 4, 6 and the whole balance exactly, and starts a hunt each time", async function () {
      const players = [alice, bob, carol, dave, erin];
      const fees = [0n, 4n * CUSDT, FEE, 6n * CUSDT, OUTFIT];
      const s = await readyStack(owner, players);
      const bankBefore = await heldBy(s, s.gameAddress);
      expect(await s.game.capacityLeft()).to.equal(1_000n);

      for (const [i, player] of players.entries()) {
        const before = await balanceOf(s, player);
        const huntId = await start(s, player, fees[i]!);
        expect(huntId).to.equal(BigInt(i + 1));
        expect(await s.game.huntCount()).to.equal(BigInt(i + 1));
        expect(await s.game.capacityLeft()).to.equal(1_000n - BigInt(i + 1));
        const kept = fees[i] === FEE ? FEE : 0n;
        expect(await balanceOf(s, player), `fee ${fees[i]}`).to.equal(before - kept);
        const paid = (await s.game.handlesOf(huntId)).paid as Handle;
        expect(await fhevm.cleartextDb.readBool({ ebool: paid })).to.equal(fees[i] === FEE);
      }
      expect(await heldBy(s, s.gameAddress)).to.equal(bankBefore + FEE);
    });

    it("a second start while live reverts HuntAlreadyLive and moves no money", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const before = await balanceOf(s, alice);
      await expect(sendFee(s, alice, FEE)).to.be.revertedWithCustomError(s.game, "HuntAlreadyLive");
      expect(await balanceOf(s, alice)).to.equal(before);
      expect([await s.game.huntCount(), await s.game.liveHuntOf(alice.address)]).to.deep.equal([1n, huntId]);
    });
  });

  describe("4. grant audit [C1.1, C1.2]", function () {
    it("only the game may use any hunt value, plus the player on each clue, until reveal and publish open exactly what they promise", async function () {
      const s = await readyStack(owner, [alice]);
      const acl = await aclOf(s);
      const parties: Party[] = [
        { name: "player", address: alice.address },
        { name: "stranger", address: dave.address },
        { name: "token", address: s.cusdtAddress },
        { name: "game", address: s.gameAddress },
      ];
      const everHeld = new Set<string>();
      const remember = async (huntId: bigint) => {
        const h = await s.game.handlesOf(huntId);
        for (const handle of [h.treasure, h.paid, h.winnings, await foundOf(s, huntId), ...h.squares, ...h.clues]) {
          if (handle !== ethers.ZeroHash) everHeld.add(handle.toLowerCase());
        }
      };
      const expectNoOtherGrants = (receipt: Receipt, gameGrants: { account: string; handle?: string }[]) => {
        const { grants, published } = aclLogs(acl, receipt);
        const byGame = grants.filter((g) => g.caller === s.gameAddress);
        expect(byGame.map((g) => g.account)).to.deep.equal(gameGrants.map((g) => g.account));
        for (const [i, expected] of gameGrants.entries()) if (expected.handle) expect(byGame[i]!.handle).to.equal(expected.handle);
        for (const g of grants.filter((g) => g.caller !== s.gameAddress)) {
          expect(everHeld.has(g.handle), `${g.caller} granted a hunt value to ${g.account}`).to.equal(false);
        }
        expect(published).to.deep.equal([]);
      };

      const started = await mined(sendFee(s, alice, FEE));
      const huntId = await s.game.liveHuntOf(alice.address);
      await remember(huntId);
      expectNoOtherGrants(started, Array(4).fill({ account: s.gameAddress }));
      expect(await grantMap(s, acl, huntId, parties)).to.deep.equal(expectedGrants(0, []));

      const treasureHandle = (await s.game.handlesOf(huntId)).treasure as Handle;
      for (const user of [alice, dave]) {
        const error = await refusal(
          fhevm.helpers.decryptUint8({ euint8: treasureHandle, contractAddress: s.gameAddress, userAddress: user.address }),
        );
        expect(error.message).to.match(/is not authorized to decrypt/);
      }
      expect((await refusal(fhevm.helpers.decryptPublicUint8({ euint8: treasureHandle }))).message).to.match(
        /is not allowed for public decryption/,
      );

      const treasure = await treasureOf(s, huntId);
      const squares = [missOf(treasure), treasure ^ 0x01, treasure, treasure ^ 0x10, treasure, treasure ^ 0x11];
      for (const [i, square] of squares.entries()) {
        const { clue, receipt } = await dig(s, alice, huntId, square);
        await remember(huntId);
        const own = { account: s.gameAddress };
        expectNoOtherGrants(receipt, [own, own, own, own, { account: alice.address, handle: clue.toLowerCase() }]);
        expect(await grantMap(s, acl, huntId, parties), `after dig ${i}`).to.deep.equal(expectedGrants(i + 1, []));
      }

      const finished = await mined(s.game.connect(alice).finish(huntId));
      expectNoOtherGrants(finished, []);
      expect(await grantMap(s, acl, huntId, parties)).to.deep.equal(expectedGrants(6, []));

      await mineTo(finished.blockNumber + REVEAL_DELAY - 1);
      const requested = await mined(s.game.connect(dave).requestReveal(huntId));
      expect(aclLogs(acl, requested).published).to.deep.equal([treasureHandle.toLowerCase()]);
      expect(await grantMap(s, acl, huntId, parties)).to.deep.equal(expectedGrants(6, ["treasure"]));

      await mined(s.game.connect(alice).publish(huntId));
      const published = ["treasure", "paid", "winnings", ...squares.flatMap((_, i) => [`square ${i}`, `clue ${i}`])];
      expect(await grantMap(s, acl, huntId, parties)).to.deep.equal(expectedGrants(6, published));
    });

    it("[C1.2] in the same transaction, a player contract cannot use the treasure, paid flag or winnings, even through one-transaction grants", async function () {
      const s = await readyStack(owner, []);
      const probe = await ethers.deployContract("GrantProbe", [s.game]);
      const probeAddress = await probe.getAddress();
      await mined(s.usdt.mint(owner.address, OUTFIT));
      await mined(s.usdt.connect(owner).approve(s.cusdtAddress, OUTFIT));
      await mined(s.cusdt.connect(owner).wrap(probeAddress, OUTFIT));

      const fee = await fhevm.helpers.encryptUint64({ value: FEE, contractAddress: s.cusdtAddress, userAddress: probeAddress });
      const square = await fhevm.helpers.encryptUint8({ value: 0x5a, contractAddress: s.gameAddress, userAddress: probeAddress });
      const receipt = await mined(probe.run(fee.externalEuint64, fee.inputProof, square.externalEuint8, square.inputProof));

      const huntId = await s.game.huntCount();
      expect(await stateOf(s, huntId)).to.include({ player: probeAddress, stage: STAGE.Live, digs: 1n });
      const h = await s.game.handlesOf(huntId);
      expect(await fhevm.cleartextDb.readBool({ ebool: h.paid as Handle })).to.equal(true);

      const targets = ["treasure", "paid", "winnings", "square 0", "clue 0"];
      const actions = ["allowThis", "compute", "makePublic"];
      const handles = [h.treasure, h.paid, h.winnings, h.squares[0], h.clues[0]];
      const refusals = new ethers.Interface(["error SenderNotAllowed(address sender)", "error ACLNotAllowed(bytes32 handle, address account)"]);
      const tries = receipt.logs
        .filter((log) => log.address === probeAddress)
        .map((log) => probe.interface.parseLog(log))
        .filter((event) => event?.name === "Tried");
      expect(tries.length).to.equal(15);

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
      for (const target of ["treasure", "paid", "winnings"]) {
        for (const [action, error] of Object.entries(sealed)) expected[`${target} ${action}`] = error;
      }
      // All three uses of the dug square go through: Zama's library lends every verified input back to
      // whoever sent it for the rest of the transaction. That is no secret: the player chose the square.
      for (const action of actions) expected[`square 0 ${action}`] = "used";
      for (const action of actions) expected[`clue 0 ${action}`] = "used";
      expect(outcomes).to.deep.equal(expected);
    });
  });

  describe("5. dig", function () {
    it("reverts NotLive for an unknown id and a finished hunt, and NotPlayer for anyone but the player", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const forAlice = await digInput(s, alice, 0x12);
      const forDave = await digInput(s, dave, 0x12);

      for (const id of [0n, UNKNOWN_HUNT]) {
        await expect(s.game.connect(alice).dig(id, forAlice.externalEuint8, forAlice.inputProof)).to.be.revertedWithCustomError(
          s.game,
          "NotLive",
        );
      }
      await expect(s.game.connect(dave).dig(huntId, forDave.externalEuint8, forDave.inputProof)).to.be.revertedWithCustomError(
        s.game,
        "NotPlayer",
      );

      await mined(s.game.connect(alice).finish(huntId));
      await expect(s.game.connect(alice).dig(huntId, forAlice.externalEuint8, forAlice.inputProof)).to.be.revertedWithCustomError(
        s.game,
        "NotLive",
      );
    });

    it("digs in the block before start + digWindow and reverts DigWindowClosed from exactly start + digWindow", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const deadline = (await startBlockOf(s, huntId)) + DIG_WINDOW;
      const last = await digInput(s, alice, 0x21);
      const late = await digInput(s, alice, 0x22);

      await mineTo(deadline - 2);
      const receipt = await mined(s.game.connect(alice).dig(huntId, last.externalEuint8, last.inputProof));
      expect(receipt.blockNumber).to.equal(deadline - 1);
      await expect(s.game.connect(alice).dig(huntId, late.externalEuint8, late.inputProof, NEXT_BLOCK)).to.be.revertedWithCustomError(
        s.game,
        "DigWindowClosed",
      );
      expect(await ethers.provider.getBlockNumber()).to.equal(deadline);
      expect((await s.game.huntOf(huntId)).digs).to.equal(1n);
    });

    it("the seventh dig reverts NoShovelsLeft", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      for (let i = 0; i < 6; i++) await dig(s, alice, huntId, i);
      const seventh = await digInput(s, alice, 7);
      await expect(s.game.connect(alice).dig(huntId, seventh.externalEuint8, seventh.inputProof)).to.be.revertedWithCustomError(
        s.game,
        "NoShovelsLeft",
      );
      await expect(s.game.connect(alice).dig(huntId, seventh.externalEuint8, "0x")).to.be.revertedWithCustomError(
        s.game,
        "NoShovelsLeft",
      );
      expect((await s.game.huntOf(huntId)).digs).to.equal(6n);
    });

    it("checks run in the documented order: NotLive, NotPlayer, DigWindowClosed, NoShovelsLeft, EmptyProof", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      for (let i = 0; i < 6; i++) await dig(s, alice, huntId, i);
      const input = await digInput(s, alice, 9);

      await expect(s.game.connect(dave).dig(UNKNOWN_HUNT, input.externalEuint8, "0x")).to.be.revertedWithCustomError(s.game, "NotLive");
      await expect(s.game.connect(alice).dig(huntId, input.externalEuint8, "0x")).to.be.revertedWithCustomError(
        s.game,
        "NoShovelsLeft",
      );
      await mineTo((await startBlockOf(s, huntId)) + DIG_WINDOW);
      await expect(s.game.connect(dave).dig(huntId, input.externalEuint8, "0x")).to.be.revertedWithCustomError(s.game, "NotPlayer");
      await expect(s.game.connect(alice).dig(huntId, input.externalEuint8, "0x")).to.be.revertedWithCustomError(
        s.game,
        "DigWindowClosed",
      );
    });

    it("[C1.3] refuses an empty proof, even with a clue handle, and a proof for another user, another contract or another type", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const { clue } = await dig(s, alice, huntId, 0x33);

      await expect(s.game.connect(alice).dig(huntId, clue, "0x")).to.be.revertedWithCustomError(s.game, "EmptyProof");
      const fresh = await digInput(s, alice, 0x44);
      await expect(s.game.connect(alice).dig(huntId, fresh.externalEuint8, "0x")).to.be.revertedWithCustomError(s.game, "EmptyProof");

      const forDave = await digInput(s, dave, 0x44);
      expect((await refusal(s.game.connect(alice).dig(huntId, forDave.externalEuint8, forDave.inputProof))).message).to.match(
        /InvalidSigner/,
      );
      const otherGame = await ethers.deployContract("SoloHunt", [s.cusdt, s.usdt, DIG_WINDOW, REVEAL_DELAY, owner.address]);
      const forOther = await fhevm.helpers.encryptUint8({ value: 0x44, contractAddress: await otherGame.getAddress(), userAddress: alice.address });
      expect((await refusal(s.game.connect(alice).dig(huntId, forOther.externalEuint8, forOther.inputProof))).message).to.match(
        /InvalidSigner/,
      );
      const wrongType = await fhevm.helpers.encryptUint16({ value: 0x44, contractAddress: s.gameAddress, userAddress: alice.address });
      expect((await refusal(s.game.connect(alice).dig(huntId, wrongType.externalEuint16, wrongType.inputProof))).message).to.match(
        /InvalidType/,
      );

      expect((await s.game.huntOf(huntId)).digs).to.equal(1n);
      await dig(s, alice, huntId, 0x44);
      expect((await s.game.huntOf(huntId)).digs).to.equal(2n);
    });

    it("Dug carries the hunt, the zero-based dig index and the stored clue handle", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      for (let i = 0; i < 3; i++) {
        const { clue, index, receipt } = await dig(s, alice, huntId, 0x50 + i);
        const [event] = gameEvents(s, receipt, "Dug");
        expect(event!.args.huntId).to.equal(huntId);
        expect(index).to.equal(BigInt(i));
        expect(clue).to.not.equal(ethers.ZeroHash);
        expect(clue).to.equal((await s.game.handlesOf(huntId)).clues[i]);
      }
    });

    it("a first hit on dig i pays exactly prizeForDig(i) at finish, for every i from 0 to 5 [C3.3, C3.4]", async function () {
      const s = await readyStack(owner, [alice]);
      for (let i = 0; i < 6; i++) {
        const huntId = await start(s, alice);
        const treasure = await treasureOf(s, huntId);
        for (let miss = 0; miss < i; miss++) {
          const square = treasure ^ (miss + 1);
          expect(await openClue(s, alice, (await dig(s, alice, huntId, square)).clue)).to.equal(referenceClue(treasure, square));
        }
        expect(await openClue(s, alice, (await dig(s, alice, huntId, treasure)).clue)).to.equal(5);
        expect(await winningsOf(s, huntId)).to.equal(await s.game.prizeForDig(i));

        const before = await balanceOf(s, alice);
        await expect(s.game.connect(alice).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, alice.address, false);
        expect(await balanceOf(s, alice), `hit on dig ${i}`).to.equal(before + PRIZES[i]!);
      }
    });

    it("a second hit leaves the winnings at the first hit's prize [C3.4]", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const treasure = await treasureOf(s, huntId);
      await dig(s, alice, huntId, treasure);
      expect(await winningsOf(s, huntId)).to.equal(PRIZES[0]);
      for (const square of [missOf(treasure), treasure, treasure ^ 0x01, treasure, treasure]) {
        await dig(s, alice, huntId, square);
        expect(await winningsOf(s, huntId)).to.equal(PRIZES[0]);
      }
      const before = await balanceOf(s, alice);
      await mined(s.game.connect(alice).finish(huntId));
      expect(await balanceOf(s, alice)).to.equal(before + PRIZES[0]!);
    });

    it("six misses pay 0", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const treasure = await treasureOf(s, huntId);
      for (const flip of [0xff, 0x01, 0x10, 0x11, 0xf0, 0x0f]) {
        const square = treasure ^ flip;
        expect(await openClue(s, alice, (await dig(s, alice, huntId, square)).clue)).to.equal(referenceClue(treasure, square));
      }
      expect(await fhevm.cleartextDb.readBool({ ebool: await foundOf(s, huntId) })).to.equal(false);
      const before = await balanceOf(s, alice);
      await expect(s.game.connect(alice).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(before);
      expect(await winningsOf(s, huntId)).to.equal(0n);
    });

    it("an unpaid hunt gets clue 7 on every dig and pays 0 even when it digs the treasure [C3.4, C9.3]", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice, 4n * CUSDT);
      const treasure = await treasureOf(s, huntId);
      for (const square of [treasure, missOf(treasure), treasure ^ 0x01, treasure]) {
        expect(await openClue(s, alice, (await dig(s, alice, huntId, square)).clue)).to.equal(UNPAID_CLUE);
      }
      expect(await fhevm.cleartextDb.readBool({ ebool: await foundOf(s, huntId) })).to.equal(false);
      const before = await balanceOf(s, alice);
      await mined(s.game.connect(alice).finish(huntId));
      expect(await balanceOf(s, alice)).to.equal(before);
      expect(await winningsOf(s, huntId)).to.equal(0n);
    });
  });

  describe("6. finish and claimPayout [C3.3, C3.8, C4.2]", function () {
    it("the player may finish early; a second finish reverts NotLive; the player can then start again", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const finish = await mined(s.game.connect(alice).finish(huntId));
      const [event] = gameEvents(s, finish, "HuntFinished");
      expect([event!.args.huntId, event!.args.player, event!.args.payoutDeferred]).to.deep.equal([huntId, alice.address, false]);
      expect(finish.blockNumber).to.be.lessThan((await startBlockOf(s, huntId)) + DIG_WINDOW);
      expect(await s.game.liveHuntOf(alice.address)).to.equal(0n);

      await expect(s.game.connect(alice).finish(huntId)).to.be.revertedWithCustomError(s.game, "NotLive");
      await expect(s.game.connect(dave).finish(UNKNOWN_HUNT)).to.be.revertedWithCustomError(s.game, "NotLive");
      const next = await start(s, alice);
      expect(next).to.equal(huntId + 1n);
    });

    it("a stranger reverts NotYetFinishable one block before start + digWindow, finishes at it, and the stored player is paid", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      await dig(s, alice, huntId, await treasureOf(s, huntId));
      const deadline = (await startBlockOf(s, huntId)) + DIG_WINDOW;

      await mineTo(deadline - 2);
      await expect(s.game.connect(dave).finish(huntId, NEXT_BLOCK)).to.be.revertedWithCustomError(s.game, "NotYetFinishable");
      expect(await ethers.provider.getBlockNumber()).to.equal(deadline - 1);

      const before = await balanceOf(s, alice);
      const daveBefore = await s.cusdt.confidentialBalanceOf(dave.address);
      const finish = s.game.connect(dave).finish(huntId);
      await expect(finish).to.emit(s.game, "HuntFinished").withArgs(huntId, alice.address, false);
      expect((await stateOf(s, huntId)).finishBlock).to.equal(BigInt(deadline));
      expect(await balanceOf(s, alice)).to.equal(before + PRIZES[0]!);
      expect(await s.cusdt.confidentialBalanceOf(dave.address)).to.equal(daveBefore);
    });

    it("a blocked player's payout is deferred, a claim while still blocked keeps it pending, and a stranger's claim pays once", async function () {
      const blocking = await deployBlocking();
      const s = await readyStack(owner, [alice], blocking);
      const huntId = await start(s, alice);
      await dig(s, alice, huntId, await treasureOf(s, huntId));
      await mined(blocking.connect(owner).setBlocked(alice.address, true));

      const before = await balanceOf(s, alice);
      await expect(s.game.connect(alice).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, alice.address, true);
      expect(await stateOf(s, huntId)).to.include({ stage: STAGE.Finished, payoutPending: true });
      expect(await s.game.liveHuntOf(alice.address)).to.equal(0n);
      expect(await balanceOf(s, alice)).to.equal(before);

      await expect(s.game.connect(dave).claimPayout(huntId))
        .to.be.revertedWithCustomError(blocking, "ReceiverBlocked")
        .withArgs(alice.address);
      expect((await stateOf(s, huntId)).payoutPending).to.equal(true);

      await mined(blocking.connect(owner).setBlocked(alice.address, false));
      await expect(s.game.connect(dave).claimPayout(huntId)).to.emit(s.game, "PayoutClaimed").withArgs(huntId);
      expect((await stateOf(s, huntId)).payoutPending).to.equal(false);
      expect(await balanceOf(s, alice)).to.equal(before + PRIZES[0]!);
      await expect(s.game.connect(dave).claimPayout(huntId)).to.be.revertedWithCustomError(s.game, "NoPayoutPending");
      expect(await balanceOf(s, alice)).to.equal(before + PRIZES[0]!);
    });

    it("claimPayout reverts NoPayoutPending for an unknown hunt, a live hunt and a hunt paid at finish", async function () {
      const s = await readyStack(owner, [alice, bob]);
      const live = await start(s, alice);
      const paid = await start(s, bob);
      await mined(s.game.connect(bob).finish(paid));
      for (const id of [UNKNOWN_HUNT, live, paid]) {
        await expect(s.game.connect(dave).claimPayout(id)).to.be.revertedWithCustomError(s.game, "NoPayoutPending");
      }
    });

    it("finish given just enough gas to reach the payment but too little for it reverts PayoutOutOfGas and leaves the hunt live", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      await dig(s, alice, huntId, await treasureOf(s, huntId));

      // The lowest run of limits that reach the payment but starve it; its middle is used so a small
      // shift in the mock's gas between the probe and the real call cannot push it out of the run.
      let low: bigint | undefined;
      let high: bigint | undefined;
      for (let gas = 30_000n; gas < 4_000_000n; gas += 1_000n) {
        const starved = (await finishOutcome(s, alice, huntId, gas)) === "PayoutOutOfGas";
        if (starved) {
          low ??= gas;
          high = gas;
          if (high - low >= 20_000n) break;
        } else if (low !== undefined) break;
      }
      expect(low !== undefined, "no gas limit reached the payment and starved it").to.equal(true);
      const gasLimit = (low! + high!) / 2n;

      const before = await balanceOf(s, alice);
      await expect(s.game.connect(alice).finish(huntId, { gasLimit })).to.be.revertedWithCustomError(s.game, "PayoutOutOfGas");
      expect(await stateOf(s, huntId)).to.include({ stage: STAGE.Live, finishBlock: 0n, payoutPending: false });
      expect(await s.game.liveHuntOf(alice.address)).to.equal(huntId);
      expect(await balanceOf(s, alice)).to.equal(before);

      await expect(s.game.connect(alice).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(before + PRIZES[0]!);
    });

    it("[C3.3] no gas limit lets a stranger force an unblocked winner's payout into deferral", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      await dig(s, alice, huntId, await treasureOf(s, huntId));
      await mineTo((await startBlockOf(s, huntId)) + DIG_WINDOW);
      const ceiling = (await s.game.connect(dave).finish.estimateGas(huntId)) + 50_000n;

      const deferredAt: bigint[] = [];
      let paidAt = 0;
      for (let gas = 30_000n; gas <= ceiling; gas += 1_000n) {
        const outcome = await finishOutcome(s, dave, huntId, gas);
        if (outcome === "deferred") deferredAt.push(gas);
        if (outcome === "paid") paidAt++;
      }
      expect(paidAt, "no gas limit paid the winner").to.be.greaterThan(0);
      expect(deferredAt, `the winner's payout was deferred at gas limits ${deferredAt.join(", ")}`).to.deep.equal([]);
    });

    it("[C3.3] a stranger who uses up the compute meter before finish cannot force a deferral: finish reverts PayoutOutOfCompute and the hunt stays live", async function () {
      const s = await readyStack(owner, [alice]);
      const burner = await ethers.deployContract("ComputeBurner");
      const huntId = await start(s, alice);
      await dig(s, alice, huntId, await treasureOf(s, huntId));
      await mineTo((await startBlockOf(s, huntId)) + DIG_WINDOW);

      // Calibrated on the mock, whose meter allows 20,000,000 per transaction: one burn round spends
      // 596,064 (two new encryptions at 32 each and a multiplication at 596,000) and the payment inside
      // finish spends 586,032. 33 rounds spend 19,670,112, under the limit, and leave 329,888, too little
      // for the payment. 32 rounds still pay (19,660,080 in all) and 34 trip the meter inside the burner.
      const rounds = 33n;
      const before = await balanceOf(s, alice);
      await expect(burner.connect(dave).burnThenFinish(s.game, huntId, rounds)).to.be.revertedWithCustomError(
        s.game,
        "PayoutOutOfCompute",
      );
      expect(await stateOf(s, huntId)).to.include({ stage: STAGE.Live, finishBlock: 0n, payoutPending: false });
      expect(await s.game.liveHuntOf(alice.address)).to.equal(huntId);
      expect(await balanceOf(s, alice)).to.equal(before);

      await expect(s.game.connect(dave).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, alice.address, false);
      expect(await balanceOf(s, alice)).to.equal(before + PRIZES[0]!);
    });

    it("a light compute burn before finish still pays without deferral", async function () {
      const s = await readyStack(owner, [alice]);
      const burner = await ethers.deployContract("ComputeBurner");
      const huntId = await start(s, alice);
      await dig(s, alice, huntId, await treasureOf(s, huntId));
      await mineTo((await startBlockOf(s, huntId)) + DIG_WINDOW);

      // Three rounds spend 1,788,192 of the 20,000,000, leaving the payment far more than its 586,032.
      const before = await balanceOf(s, alice);
      await expect(burner.connect(dave).burnThenFinish(s.game, huntId, 3n))
        .to.emit(s.game, "HuntFinished")
        .withArgs(huntId, alice.address, false);
      expect(await stateOf(s, huntId)).to.include({ stage: STAGE.Finished, payoutPending: false });
      expect(await balanceOf(s, alice)).to.equal(before + PRIZES[0]!);
    });

    it("[C3.8] a token that calls back into finish, claimPayout or fund is refused by the reentrancy guard", async function () {
      const h = await deployHookStack(owner, 10n);
      await mined(callHook(h, alice.address, alice.address));
      const huntId = await h.game.liveHuntOf(alice.address);
      const guard = h.game.interface.getError("ReentrancyGuardReentrantCall")!.selector;
      const selectors = async (txHash: string) => (await reentryReasons(h, txHash)).map((reason) => ethers.dataSlice(reason, 0, 4));

      // finish closes the hunt before it pays, so without the guard the call-back would still fail, on
      // NotLive, and the payout would still be deferred. Only the logged reason tells the two apart.
      await mined(h.hook.setReentry(h.game.interface.encodeFunctionData("finish", [huntId])));
      const finish = await h.game.connect(alice).finish(huntId);
      await expect(finish).to.emit(h.game, "HuntFinished").withArgs(huntId, alice.address, true);
      expect(await selectors(finish.hash)).to.deep.equal([guard]);
      const state = await h.game.huntOf(huntId);
      expect([state.stage, state.payoutPending]).to.deep.equal([STAGE.Finished, true]);

      await mined(h.hook.setReentry(h.game.interface.encodeFunctionData("claimPayout", [huntId])));
      await expect(h.game.connect(dave).claimPayout(huntId, NEXT_BLOCK)).to.be.revertedWithCustomError(
        h.game,
        "ReentrancyGuardReentrantCall",
      );
      expect(await selectors(await latestTransaction())).to.deep.equal([guard]);
      expect((await h.game.huntOf(huntId)).payoutPending).to.equal(true);

      await mined(h.usdt.mint(owner.address, MAX_PRIZE));
      await mined(h.usdt.connect(owner).approve(h.game, MAX_PRIZE));
      await mined(h.hook.setReentry(h.game.interface.encodeFunctionData("fund", [MAX_PRIZE])));
      const deposits = await h.game.depositsTotal();
      await expect(h.game.connect(owner).fund(MAX_PRIZE, NEXT_BLOCK)).to.be.revertedWithCustomError(
        h.game,
        "ReentrancyGuardReentrantCall",
      );
      expect(await selectors(await latestTransaction())).to.deep.equal([guard]);
      expect(await h.game.depositsTotal()).to.equal(deposits);

      await mined(h.hook.setReentry("0x"));
      await expect(h.game.connect(dave).claimPayout(huntId)).to.emit(h.game, "PayoutClaimed").withArgs(huntId);
    });
  });

  describe("7. reveal [C1.5, C4.2, C4.4]", function () {
    it("requestReveal reverts NotFinished for an unknown, a live and an already requested hunt", async function () {
      const s = await readyStack(owner, [alice, bob]);
      const live = await start(s, alice);
      const requested = await start(s, bob);
      await finishAndRequestReveal(s, bob, requested);
      for (const id of [UNKNOWN_HUNT, live, requested]) {
        await expect(s.game.connect(dave).requestReveal(id)).to.be.revertedWithCustomError(s.game, "NotFinished");
      }
    });

    it("requestReveal reverts RevealTooEarly one block before finish + revealDelay and succeeds at it with the treasure handle", async function () {
      const s = await readyStack(owner, [alice]);
      const huntId = await start(s, alice);
      const finished = await mined(s.game.connect(alice).finish(huntId));
      const onTime = finished.blockNumber + REVEAL_DELAY;

      await mineTo(onTime - 2);
      await expect(s.game.connect(dave).requestReveal(huntId, NEXT_BLOCK)).to.be.revertedWithCustomError(s.game, "RevealTooEarly");
      expect(await ethers.provider.getBlockNumber()).to.equal(onTime - 1);

      const treasureHandle = (await s.game.handlesOf(huntId)).treasure;
      const request = s.game.connect(dave).requestReveal(huntId);
      await expect(request).to.emit(s.game, "RevealRequested").withArgs(huntId, treasureHandle);
      expect(await ethers.provider.getBlockNumber()).to.equal(onTime);
      expect((await stateOf(s, huntId)).stage).to.equal(STAGE.RevealRequested);
    });

    it("confirmReveal reverts NotRevealRequested for an unknown, a live and a finished hunt", async function () {
      const s = await readyStack(owner, [alice, bob]);
      const live = await start(s, alice);
      const finished = await start(s, bob);
      await mined(s.game.connect(bob).finish(finished));
      for (const id of [UNKNOWN_HUNT, live, finished]) {
        await expect(s.game.connect(dave).confirmReveal(id, 0, "0x00")).to.be.revertedWithCustomError(s.game, "NotRevealRequested");
      }
    });

    it("confirmReveal rejects a wrong square and another hunt's proof, then stores and emits the proven square once", async function () {
      const s = await readyStack(owner, [alice, bob]);
      const a = await start(s, alice);
      const b = await start(s, bob);
      const aProof = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: await finishAndRequestReveal(s, alice, a) });
      const bProof = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: await finishAndRequestReveal(s, bob, b) });
      expect(aProof.clearValue).to.equal(await treasureOf(s, a));

      const wrong = (aProof.clearValue + 1) % 256;
      expect(
        (await refusal(s.game.connect(dave).confirmReveal(a, wrong, aProof.checkSignaturesArgs.decryptionProof))).message,
      ).to.match(/KMSInvalidSigner/);
      expect(
        (await refusal(s.game.connect(dave).confirmReveal(a, bProof.clearValue, bProof.checkSignaturesArgs.decryptionProof))).message,
      ).to.match(/KMSInvalidSigner/);
      expect((await stateOf(s, a)).stage).to.equal(STAGE.RevealRequested);

      await expect(s.game.connect(dave).confirmReveal(a, aProof.clearValue, aProof.checkSignaturesArgs.decryptionProof))
        .to.emit(s.game, "TreasureRevealed")
        .withArgs(a, aProof.clearValue);
      expect(await stateOf(s, a)).to.include({ stage: STAGE.Revealed, clearTreasure: BigInt(aProof.clearValue) });
      await expect(
        s.game.connect(dave).confirmReveal(a, aProof.clearValue, aProof.checkSignaturesArgs.decryptionProof),
      ).to.be.revertedWithCustomError(s.game, "NotRevealRequested");
    });
  });

  describe("8. publish [C4.3, C9.3]", function () {
    it("reverts NotPlayer for a stranger and an unknown hunt, NotRevealed while live and finished, and AlreadyPublished the second time", async function () {
      const s = await readyStack(owner, [alice, bob, carol]);
      const live = await start(s, alice);
      const finished = await start(s, bob);
      await mined(s.game.connect(bob).finish(finished));
      const requested = await start(s, carol);
      await finishAndRequestReveal(s, carol, requested);

      await expect(s.game.connect(dave).publish(requested)).to.be.revertedWithCustomError(s.game, "NotPlayer");
      await expect(s.game.connect(dave).publish(UNKNOWN_HUNT)).to.be.revertedWithCustomError(s.game, "NotPlayer");
      await expect(s.game.connect(alice).publish(live)).to.be.revertedWithCustomError(s.game, "NotRevealed");
      await expect(s.game.connect(bob).publish(finished)).to.be.revertedWithCustomError(s.game, "NotRevealed");

      await expect(s.game.connect(carol).publish(requested)).to.emit(s.game, "HuntPublished").withArgs(requested);
      expect((await stateOf(s, requested)).published).to.equal(true);
      await expect(s.game.connect(carol).publish(requested)).to.be.revertedWithCustomError(s.game, "AlreadyPublished");
    });

    it("opens exactly the digs made, the paid flag and the winnings, for hunts with 0, 3 and 6 digs", async function () {
      const s = await readyStack(owner, [alice, bob, carol]);
      const acl = await aclOf(s);
      const plans: { player: Signer; digs: (treasure: number) => number[]; prize: bigint; confirmFirst: boolean }[] = [
        { player: alice, digs: () => [], prize: 0n, confirmFirst: false },
        { player: bob, digs: (t) => [missOf(t), t, t ^ 0x01], prize: PRIZES[1]!, confirmFirst: true },
        { player: carol, digs: (t) => [0xff, 0x01, 0x10, 0x11, 0xf0, 0x0f].map((flip) => t ^ flip), prize: 0n, confirmFirst: false },
      ];

      for (const plan of plans) {
        const huntId = await start(s, plan.player);
        const treasure = await treasureOf(s, huntId);
        const squares = plan.digs(treasure);
        for (const square of squares) await dig(s, plan.player, huntId, square);
        const treasureHandle = await finishAndRequestReveal(s, plan.player, huntId);
        if (plan.confirmFirst) {
          const proof = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: treasureHandle });
          await mined(s.game.connect(dave).confirmReveal(huntId, proof.clearValue, proof.checkSignaturesArgs.decryptionProof));
        }
        await expect(s.game.connect(plan.player).publish(huntId)).to.emit(s.game, "HuntPublished").withArgs(huntId);

        const h = await s.game.handlesOf(huntId);
        for (let i = 0; i < 6; i++) {
          if (i < squares.length) {
            expect(await fhevm.helpers.decryptPublicUint8({ euint8: h.squares[i] as Handle })).to.equal(squares[i]);
            expect(await fhevm.helpers.decryptPublicUint8({ euint8: h.clues[i] as Handle })).to.equal(referenceClue(treasure, squares[i]!));
          } else {
            expect([h.squares[i], h.clues[i]], `dig ${i} of a ${squares.length}-dig hunt`).to.deep.equal([ethers.ZeroHash, ethers.ZeroHash]);
          }
        }
        expect(await fhevm.helpers.decryptPublicBool({ ebool: h.paid as Handle })).to.equal(true);
        expect(await fhevm.helpers.decryptPublicUint64({ euint64: h.winnings as Handle })).to.equal(plan.prize);
        expect(await acl.getFunction("isAllowedForDecryption")(await foundOf(s, huntId))).to.equal(false);
      }
    });
  });

  describe("9. fund [C3.2]", function () {
    it("reverts BadAmount for 0 and for one unit above MAX_FUND_PER_CALL", async function () {
      const s = await deployStack(owner);
      await mined(s.usdt.mint(carol.address, MAX_FUND_PER_CALL + 1n));
      await mined(s.usdt.connect(carol).approve(s.game, MAX_FUND_PER_CALL + 1n));
      for (const amount of [0n, MAX_FUND_PER_CALL + 1n]) {
        await expect(s.game.connect(carol).fund(amount)).to.be.revertedWithCustomError(s.game, "BadAmount");
      }
      expect(await s.game.depositsTotal()).to.equal(0n);
    });

    it("reverts with the token's allowance error when the funder has not approved the game", async function () {
      const s = await deployStack(owner);
      await mined(s.usdt.mint(carol.address, CUSDT));
      await expect(s.game.connect(carol).fund(CUSDT)).to.be.revertedWithCustomError(s.usdt, "ERC20InsufficientAllowance");
      expect(await s.game.depositsTotal()).to.equal(0n);
    });

    it("raises depositsTotal and the game's cUSDT by exactly the amount and emits Funded, also while paused", async function () {
      const s = await deployStack(owner);
      const amount = 1_234n * CUSDT + 5n;
      await mined(s.usdt.mint(carol.address, 2n * amount));
      await mined(s.usdt.connect(carol).approve(s.game, 2n * amount));
      for (const paused of [false, true]) {
        if (paused) await mined(s.game.connect(owner).pause());
        const total = await s.game.depositsTotal();
        const bank = await heldBy(s, s.gameAddress);
        const wallet = await s.usdt.balanceOf(carol.address);
        await expect(s.game.connect(carol).fund(amount)).to.emit(s.game, "Funded").withArgs(carol.address, amount);
        expect(await s.game.depositsTotal(), `paused ${paused}`).to.equal(total + amount);
        expect(await heldBy(s, s.gameAddress)).to.equal(bank + amount);
        expect(await s.usdt.balanceOf(carol.address)).to.equal(wallet - amount);
        expect(await s.usdt.balanceOf(s.gameAddress)).to.equal(0n);
        expect(await s.usdt.allowance(s.gameAddress, s.cusdtAddress)).to.equal(0n);
      }
      expect(await s.game.paused()).to.equal(true);
    });

    it("cUSDT that reaches the game any other way (a fee, a plain transfer) does not raise depositsTotal", async function () {
      const s = await readyStack(owner, [alice]);
      const total = await s.game.depositsTotal();
      const bank = await heldBy(s, s.gameAddress);
      await start(s, alice);
      const gift = await fhevm.helpers.encryptUint64({ value: 10n * CUSDT, contractAddress: s.cusdtAddress, userAddress: alice.address });
      await mined(s.cusdt.connect(alice)["confidentialTransfer(address,bytes32,bytes)"](s.gameAddress, gift.externalEuint64, gift.inputProof));
      expect(await heldBy(s, s.gameAddress)).to.equal(bank + FEE + 10n * CUSDT);
      expect(await s.game.depositsTotal()).to.equal(total);
      expect(await s.game.capacityLeft()).to.equal(total / MAX_PRIZE - 1n);
    });

    it("[C5.3] used-up cover can always be replaced: past 10,000,000 cUSDT of lifetime deposits and 100,000 hunts, a funded bank starts again", async function () {
      const s = await readyStack(owner, [alice]);
      const hunts = 100_000n;
      await setWord(s.gameAddress, await slotOf("huntCount"), hunts);
      await setWord(s.gameAddress, await slotOf("depositsTotal"), hunts * MAX_PRIZE);
      expect([await s.game.huntCount(), await s.game.depositsTotal()]).to.deep.equal([hunts, TEN_MILLION]);
      expect(await s.game.capacityLeft()).to.equal(0n);

      const before = await balanceOf(s, alice);
      await expect(sendFee(s, alice, FEE)).to.be.revertedWithCustomError(s.game, "BankFull");
      expect(await balanceOf(s, alice)).to.equal(before);
      expect(await s.game.huntCount()).to.equal(hunts);

      await mined(s.usdt.mint(dave.address, MAX_PRIZE));
      await mined(s.usdt.connect(dave).approve(s.game, MAX_PRIZE));
      await expect(s.game.connect(dave).fund(MAX_PRIZE)).to.emit(s.game, "Funded").withArgs(dave.address, MAX_PRIZE);
      expect(await s.game.depositsTotal()).to.equal(TEN_MILLION + MAX_PRIZE);
      expect(await s.game.capacityLeft()).to.equal(1n);

      expect(await start(s, alice)).to.equal(hunts + 1n);
      expect(await s.game.capacityLeft()).to.equal(0n);
    });

    it("fund keeps working past 10,000,000 cUSDT of lifetime deposits", async function () {
      const s = await deployStack(owner);
      const calls = 101n;
      await mined(s.usdt.mint(carol.address, calls * MAX_FUND_PER_CALL));
      await mined(s.usdt.connect(carol).approve(s.game, calls * MAX_FUND_PER_CALL));
      for (let i = 1n; i < calls; i++) await mined(s.game.connect(carol).fund(MAX_FUND_PER_CALL));
      expect(await s.game.depositsTotal()).to.equal(TEN_MILLION);

      await expect(s.game.connect(carol).fund(MAX_FUND_PER_CALL)).to.emit(s.game, "Funded").withArgs(carol.address, MAX_FUND_PER_CALL);
      expect(await s.game.depositsTotal()).to.equal(calls * MAX_FUND_PER_CALL);
      expect(await heldBy(s, s.gameAddress)).to.equal(calls * MAX_FUND_PER_CALL);
      expect(await s.game.capacityLeft()).to.equal((calls * MAX_FUND_PER_CALL) / MAX_PRIZE);
    });
  });

  describe("10. owner [C3.7]", function () {
    it("only the owner may pause and unpause; each emits its event and refuses a repeat", async function () {
      const s = await deployStack(owner);
      for (const action of ["pause", "unpause"] as const) {
        await expect(s.game.connect(dave)[action]())
          .to.be.revertedWithCustomError(s.game, "OwnableUnauthorizedAccount")
          .withArgs(dave.address);
      }
      await expect(s.game.connect(owner).unpause()).to.be.revertedWithCustomError(s.game, "ExpectedPause");
      await expect(s.game.connect(owner).pause()).to.emit(s.game, "Paused").withArgs(owner.address);
      expect(await s.game.paused()).to.equal(true);
      await expect(s.game.connect(owner).pause()).to.be.revertedWithCustomError(s.game, "EnforcedPause");
      await expect(s.game.connect(dave).unpause()).to.be.revertedWithCustomError(s.game, "OwnableUnauthorizedAccount");
      await expect(s.game.connect(owner).unpause()).to.emit(s.game, "Unpaused").withArgs(owner.address);
      expect(await s.game.paused()).to.equal(false);
    });

    it("while paused a start reverts EnforcedPause, and dig, finish, claimPayout, requestReveal, confirmReveal, publish and fund all work", async function () {
      const blocking = await deployBlocking();
      const s = await readyStack(owner, [alice, bob, carol], blocking);
      const first = await start(s, alice);
      const second = await start(s, bob);
      await mined(s.game.connect(owner).pause());

      const before = await balanceOf(s, carol);
      await expect(sendFee(s, carol, FEE)).to.be.revertedWithCustomError(s.game, "EnforcedPause");
      expect(await balanceOf(s, carol)).to.equal(before);

      await dig(s, alice, first, await treasureOf(s, first));
      await dig(s, bob, second, missOf(await treasureOf(s, second)));

      await mined(blocking.connect(owner).setBlocked(alice.address, true));
      await expect(s.game.connect(alice).finish(first)).to.emit(s.game, "HuntFinished").withArgs(first, alice.address, true);
      await mined(blocking.connect(owner).setBlocked(alice.address, false));
      const aliceBefore = await balanceOf(s, alice);
      await expect(s.game.connect(dave).claimPayout(first)).to.emit(s.game, "PayoutClaimed").withArgs(first);
      expect(await balanceOf(s, alice)).to.equal(aliceBefore + PRIZES[0]!);

      const proof = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: await finishAndRequestReveal(s, bob, second) });
      await expect(s.game.connect(dave).confirmReveal(second, proof.clearValue, proof.checkSignaturesArgs.decryptionProof))
        .to.emit(s.game, "TreasureRevealed")
        .withArgs(second, proof.clearValue);
      await expect(s.game.connect(bob).publish(second)).to.emit(s.game, "HuntPublished").withArgs(second);

      await mined(s.usdt.mint(carol.address, CUSDT));
      await mined(s.usdt.connect(carol).approve(s.game, CUSDT));
      await expect(s.game.connect(carol).fund(CUSDT)).to.emit(s.game, "Funded").withArgs(carol.address, CUSDT);
      expect(await s.game.paused()).to.equal(true);
    });

    it("rescueERC20 is owner only, refuses the zero recipient, returns a stray ERC-20 with ERC20Rescued, and cannot move the cUSDT bank", async function () {
      const s = await readyStack(owner, []);
      const stray = 7n * CUSDT;
      await mined(s.usdt.mint(s.gameAddress, stray));

      await expect(s.game.connect(dave).rescueERC20(s.usdt, dave.address, stray))
        .to.be.revertedWithCustomError(s.game, "OwnableUnauthorizedAccount")
        .withArgs(dave.address);
      await expect(s.game.connect(owner).rescueERC20(s.usdt, ethers.ZeroAddress, stray)).to.be.revertedWithCustomError(
        s.game,
        "ZeroRecipient",
      );
      await expect(s.game.connect(owner).rescueERC20(s.usdt, carol.address, stray))
        .to.emit(s.game, "ERC20Rescued")
        .withArgs(s.usdtAddress, carol.address, stray);
      expect([await s.usdt.balanceOf(carol.address), await s.usdt.balanceOf(s.gameAddress)]).to.deep.equal([stray, 0n]);

      const bank = await heldBy(s, s.gameAddress);
      await expect(s.game.connect(owner).rescueERC20(s.cusdtAddress, owner.address, 1n)).to.be.revertedWithCustomError(
        s.game,
        "CusdtNotRescuable",
      );
      expect(await heldBy(s, s.gameAddress)).to.equal(bank);
    });

    it("ownership moves in two steps: nothing changes until the pending owner accepts, and only they can", async function () {
      const s = await deployStack(owner);
      await expect(s.game.connect(dave).transferOwnership(dave.address))
        .to.be.revertedWithCustomError(s.game, "OwnableUnauthorizedAccount")
        .withArgs(dave.address);
      await expect(s.game.connect(owner).transferOwnership(bob.address))
        .to.emit(s.game, "OwnershipTransferStarted")
        .withArgs(owner.address, bob.address);
      expect([await s.game.owner(), await s.game.pendingOwner()]).to.deep.equal([owner.address, bob.address]);
      await expect(s.game.connect(bob).pause()).to.be.revertedWithCustomError(s.game, "OwnableUnauthorizedAccount");
      await expect(s.game.connect(dave).acceptOwnership())
        .to.be.revertedWithCustomError(s.game, "OwnableUnauthorizedAccount")
        .withArgs(dave.address);

      await expect(s.game.connect(bob).acceptOwnership()).to.emit(s.game, "OwnershipTransferred").withArgs(owner.address, bob.address);
      expect([await s.game.owner(), await s.game.pendingOwner()]).to.deep.equal([bob.address, ethers.ZeroAddress]);
      await expect(s.game.connect(owner).pause()).to.be.revertedWithCustomError(s.game, "OwnableUnauthorizedAccount");
      await expect(s.game.connect(bob).pause()).to.emit(s.game, "Paused").withArgs(bob.address);
    });

    it("the owner's only powers are pause, unpause, rescueERC20 and ownership; nothing withdraws the bank", async function () {
      const s = await deployStack(owner);
      const writes: string[] = [];
      s.game.interface.forEachFunction((f) => {
        if (f.stateMutability !== "view" && f.stateMutability !== "pure") writes.push(f.name);
      });
      expect(writes.sort()).to.deep.equal(
        [
          "acceptOwnership",
          "claimPayout",
          "confirmReveal",
          "dig",
          "finish",
          "fund",
          "onConfidentialTransferReceived",
          "pause",
          "publish",
          "requestReveal",
          "rescueERC20",
          "transferOwnership",
          "unpause",
        ].sort(),
      );
      for (const caller of [owner, dave]) {
        await expect(s.game.connect(caller).renounceOwnership()).to.be.revertedWithCustomError(s.game, "RenounceDisabled");
      }
      expect(await s.game.owner()).to.equal(owner.address);
    });
  });

  describe("11. views [C1.4, C4.1]", function () {
    it("huntOf and handlesOf revert UnknownHunt for id 0 and for the next id", async function () {
      const s = await readyStack(owner, [alice]);
      await start(s, alice);
      for (const id of [0n, (await s.game.huntCount()) + 1n]) {
        await expect(s.game.huntOf(id)).to.be.revertedWithCustomError(s.game, "UnknownHunt");
        await expect(s.game.handlesOf(id)).to.be.revertedWithCustomError(s.game, "UnknownHunt");
      }
    });

    it("huntOf and handlesOf follow one hunt through every stage, and the treasure and paid handles never change", async function () {
      const s = await readyStack(owner, [alice]);
      const started = await mined(sendFee(s, alice, FEE));
      const huntId = await s.game.liveHuntOf(alice.address);
      const first = await s.game.handlesOf(huntId);
      const zeros = Array(6).fill(ethers.ZeroHash);
      expect([first.treasure, first.paid, first.winnings].includes(ethers.ZeroHash)).to.equal(false);
      expect([[...first.squares], [...first.clues]]).to.deep.equal([zeros, zeros]);
      const expected = {
        player: alice.address,
        stage: STAGE.Live,
        digs: 0n,
        startBlock: BigInt(started.blockNumber),
        finishBlock: 0n,
        payoutPending: false,
        published: false,
        clearTreasure: 0n,
      };
      expect(await stateOf(s, huntId)).to.deep.equal(expected);
      const sameSecrets = async () => {
        const h = await s.game.handlesOf(huntId);
        expect([h.treasure, h.paid]).to.deep.equal([first.treasure, first.paid]);
        return h;
      };

      const treasure = await treasureOf(s, huntId);
      const dug: { clue: Handle }[] = [];
      for (const square of [missOf(treasure), treasure]) dug.push(await dig(s, alice, huntId, square));
      const afterDigs = await sameSecrets();
      expect([...afterDigs.clues]).to.deep.equal([dug[0]!.clue, dug[1]!.clue, ...zeros.slice(2)]);
      expect(afterDigs.squares.slice(0, 2).includes(ethers.ZeroHash)).to.equal(false);
      expect([...afterDigs.squares.slice(2)]).to.deep.equal(zeros.slice(2));
      expect(afterDigs.winnings).to.not.equal(first.winnings);
      expect(await stateOf(s, huntId)).to.deep.equal({ ...expected, digs: 2n });

      const finished = await mined(s.game.connect(alice).finish(huntId));
      expect(await stateOf(s, huntId)).to.deep.equal({ ...expected, digs: 2n, stage: STAGE.Finished, finishBlock: BigInt(finished.blockNumber) });
      expect(await s.game.liveHuntOf(alice.address)).to.equal(0n);

      await mineTo(finished.blockNumber + REVEAL_DELAY - 1);
      await mined(s.game.connect(dave).requestReveal(huntId));
      const atFinish = { ...expected, digs: 2n, finishBlock: BigInt(finished.blockNumber) };
      expect(await stateOf(s, huntId)).to.deep.equal({ ...atFinish, stage: STAGE.RevealRequested });

      const proof = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: first.treasure as Handle });
      await mined(s.game.connect(dave).confirmReveal(huntId, proof.clearValue, proof.checkSignaturesArgs.decryptionProof));
      expect(await stateOf(s, huntId)).to.deep.equal({ ...atFinish, stage: STAGE.Revealed, clearTreasure: BigInt(treasure) });

      await mined(s.game.connect(alice).publish(huntId));
      expect(await stateOf(s, huntId)).to.deep.equal({ ...atFinish, stage: STAGE.Revealed, clearTreasure: BigInt(treasure), published: true });
      const last = await sameSecrets();
      expect([...last.clues]).to.deep.equal([...afterDigs.clues]);
      expect([...last.squares]).to.deep.equal([...afterDigs.squares]);
      expect(last.winnings).to.equal(afterDigs.winnings);
    });

    it("clueOf matches the JS reference on 1,024 seeded pairs and on every corner pair", async function () {
      const s = await deployStack(owner);
      const random = seeded(0xc1);
      const corners = [0x00, 0x0f, 0xf0, 0xff];
      const pairs = [
        ...Array.from({ length: 1_024 }, () => [Math.floor(random() * 256), Math.floor(random() * 256)]),
        ...corners.flatMap((t) => corners.map((q) => [t, q])),
      ] as [number, number][];
      const onChain = await Promise.all(pairs.map(([treasure, square]) => s.game.clueOf(treasure, square)));
      const mismatches = pairs.filter(([treasure, square], i) => Number(onChain[i]) !== referenceClue(treasure, square));
      expect(pairs.length).to.equal(1_040);
      expect(mismatches).to.deep.equal([]);
    });

    it("prizeForDig returns the prize table and panics above index 5", async function () {
      const s = await deployStack(owner);
      for (let i = 0; i < 6; i++) expect(await s.game.prizeForDig(i)).to.equal(PRIZES[i]);
      await expect(s.game.prizeForDig(6)).to.be.revertedWithPanic(0x32);
    });
  });
});
