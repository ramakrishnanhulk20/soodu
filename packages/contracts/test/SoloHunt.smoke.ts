// Does NOT cover: Sepolia or Zama's real cUSDT, most revert paths, the access-list audit, pause, rescue, publish, fuzzing, leak tests or compute limits.
import { expect } from "chai";
import { network } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type { Outfitter, SoloHunt, TestCusdt, TestCusdtBlocking, TestUSDT } from "../types/ethers-contracts/index.js";

const { ethers, fhevm } = await network.create();

const DIG_WINDOW = 50;
const REVEAL_DELAY = 96;
const CUSDT = 1_000_000n;
const STAGE_REVEALED = 4n;

type Handle = `0x${string}`;
type Stack = {
  usdt: TestUSDT;
  cusdt: TestCusdt;
  game: SoloHunt;
  outfitter: Outfitter;
  cusdtAddress: string;
  gameAddress: string;
  outfitterAddress: string;
};

async function deployStack(owner: HardhatEthersSigner, blocking?: TestCusdtBlocking): Promise<Stack> {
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
    cusdtAddress: await cusdt.getAddress(),
    gameAddress: await game.getAddress(),
    outfitterAddress: await outfitter.getAddress(),
  };
}

/** The player's cUSDT balance, opened the way the player opens it. Never held means zero. */
async function balanceOf(stack: Stack, player: HardhatEthersSigner): Promise<bigint> {
  const handle = (await stack.cusdt.confidentialBalanceOf(player.address)) as Handle;
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: stack.cusdtAddress, userAddress: player.address });
}

/** Any account's cUSDT balance, read straight from the mock's cleartext store. Never held means zero. */
async function heldBy(stack: Stack, account: string): Promise<bigint> {
  const handle = (await stack.cusdt.confidentialBalanceOf(account)) as Handle;
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.cleartextDb.readUint64({ euint64: handle });
}

async function start(stack: Stack, player: HardhatEthersSigner, amount: bigint): Promise<bigint> {
  const input = await fhevm.helpers.encryptUint64({ value: amount, contractAddress: stack.cusdtAddress, userAddress: player.address });
  const tx = await stack.cusdt
    .connect(player)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](stack.gameAddress, input.externalEuint64, input.inputProof, "0x");
  await expect(tx).to.emit(stack.game, "HuntStarted");
  const huntId = await stack.game.liveHuntOf(player.address);
  expect(huntId).to.not.equal(0n);
  return huntId;
}

async function dig(stack: Stack, player: HardhatEthersSigner, huntId: bigint, square: number): Promise<Handle> {
  const input = await fhevm.helpers.encryptUint8({ value: square, contractAddress: stack.gameAddress, userAddress: player.address });
  const receipt = await (await stack.game.connect(player).dig(huntId, input.externalEuint8, input.inputProof)).wait();
  if (receipt === null || receipt.status !== 1) throw new Error("dig was not mined successfully");
  for (const log of receipt.logs) {
    if (log.address !== stack.gameAddress) continue;
    const parsed = stack.game.interface.parseLog(log);
    if (parsed?.name === "Dug") return parsed.args.clue as Handle;
  }
  throw new Error("dig emitted no Dug event");
}

async function openClue(stack: Stack, player: HardhatEthersSigner, clue: Handle): Promise<number> {
  return fhevm.helpers.decryptUint8({ euint8: clue, contractAddress: stack.gameAddress, userAddress: player.address });
}

async function treasureOf(stack: Stack, huntId: bigint): Promise<number> {
  return fhevm.cleartextDb.readUint8({ euint8: (await stack.game.handlesOf(huntId)).treasure as Handle });
}

/** Mines empty blocks until the latest block is `target`. */
async function mineTo(target: number): Promise<void> {
  const latest = await ethers.provider.getBlockNumber();
  if (target <= latest) throw new Error(`already at block ${latest}, cannot mine to ${target}`);
  await ethers.provider.send("hardhat_mine", [`0x${(target - latest).toString(16)}`]);
  expect(await ethers.provider.getBlockNumber()).to.equal(target);
}

describe("SoloHunt smoke", function () {
  this.timeout(600_000);

  let owner: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;
  let dave: HardhatEthersSigner;

  before(async function () {
    [owner, alice, bob, carol, dave] = await ethers.getSigners();
  });

  it("(a) outfit gives the caller 100 cUSDT and leaves the Outfitter holding no test USDT and no cUSDT", async function () {
    const s = await deployStack(owner);
    expect(await balanceOf(s, alice)).to.equal(0n);

    await expect(s.outfitter.connect(alice).outfit()).to.emit(s.outfitter, "Outfitted").withArgs(alice.address);

    expect(await balanceOf(s, alice)).to.equal(100n * CUSDT);
    expect(await s.usdt.balanceOf(s.outfitterAddress)).to.equal(0n);
    expect(await heldBy(s, s.outfitterAddress)).to.equal(0n);
  });

  it("(b) fundBank raises depositsTotal by 100,000 cUSDT and capacityLeft to 1000", async function () {
    const s = await deployStack(owner);
    const before = await s.game.depositsTotal();
    expect(await s.game.capacityLeft()).to.equal(0n);

    await expect(s.outfitter.connect(alice).fundBank())
      .to.emit(s.outfitter, "BankFunded")
      .withArgs(alice.address)
      .and.to.emit(s.game, "Funded")
      .withArgs(s.outfitterAddress, 100_000n * CUSDT);

    expect(await s.game.depositsTotal()).to.equal(before + 100_000n * CUSDT);
    expect(await s.game.capacityLeft()).to.equal(1000n);
    expect(await heldBy(s, s.gameAddress)).to.equal(100_000n * CUSDT);
    expect(await s.usdt.balanceOf(s.outfitterAddress)).to.equal(0n);
    expect(await heldBy(s, s.outfitterAddress)).to.equal(0n);
  });

  it("(c) a paid hunt that hits on dig 2 and digs the same square again is paid exactly 25 cUSDT at finish", async function () {
    const s = await deployStack(owner);
    await (await s.outfitter.connect(owner).fundBank()).wait();
    await (await s.outfitter.connect(alice).outfit()).wait();

    const beforeStart = await balanceOf(s, alice);
    const huntId = await start(s, alice, 5n * CUSDT);
    expect(await balanceOf(s, alice)).to.equal(beforeStart - 5n * CUSDT);

    const treasure = await treasureOf(s, huntId);
    const miss = treasure ^ 0xff;
    const clues = [await dig(s, alice, huntId, miss), await dig(s, alice, huntId, treasure), await dig(s, alice, huntId, treasure)];
    const opened = await Promise.all(clues.map((clue) => openClue(s, alice, clue)));
    expect(opened).to.deep.equal([Number(await s.game.clueOf(treasure, miss)), 5, 5]);

    const beforeFinish = await balanceOf(s, alice);
    await expect(s.game.connect(alice).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, alice.address, false);
    expect(await balanceOf(s, alice)).to.equal(beforeFinish + 25n * CUSDT);
    expect(await s.game.liveHuntOf(alice.address)).to.equal(0n);
  });

  it("(d) an unpaid hunt started with 4 cUSDT is refunded, every clue is 7 and finish pays 0", async function () {
    const s = await deployStack(owner);
    await (await s.outfitter.connect(owner).fundBank()).wait();
    await (await s.outfitter.connect(bob).outfit()).wait();

    const beforeStart = await balanceOf(s, bob);
    const huntId = await start(s, bob, 4n * CUSDT);
    expect(await balanceOf(s, bob)).to.equal(beforeStart);

    const treasure = await treasureOf(s, huntId);
    const squares = [treasure, treasure ^ 0xff, treasure ^ 0x01, treasure];
    for (const square of squares) {
      expect(await openClue(s, bob, await dig(s, bob, huntId, square))).to.equal(7);
    }

    const beforeFinish = await balanceOf(s, bob);
    await expect(s.game.connect(bob).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, bob.address, false);
    expect(await balanceOf(s, bob)).to.equal(beforeFinish);
    expect(await fhevm.cleartextDb.readUint64({ euint64: (await s.game.handlesOf(huntId)).winnings as Handle })).to.equal(0n);
  });

  it("(e) finish on a blocked player defers the payout, and after unblocking claimPayout pays it", async function () {
    const blocking: TestCusdtBlocking = await ethers.deployContract("TestCusdtBlocking", [
      await (await ethers.deployContract("TestUSDT")).getAddress(),
    ]);
    const s = await deployStack(owner, blocking);
    await (await s.outfitter.connect(owner).fundBank()).wait();
    await (await s.outfitter.connect(carol).outfit()).wait();

    const huntId = await start(s, carol, 5n * CUSDT);
    const treasure = await treasureOf(s, huntId);
    expect(await openClue(s, carol, await dig(s, carol, huntId, treasure))).to.equal(5);

    await (await blocking.connect(owner).setBlocked(carol.address, true)).wait();
    const beforeFinish = await balanceOf(s, carol);
    await expect(s.game.connect(carol).finish(huntId)).to.emit(s.game, "HuntFinished").withArgs(huntId, carol.address, true);
    expect((await s.game.huntOf(huntId)).payoutPending).to.equal(true);
    expect(await balanceOf(s, carol)).to.equal(beforeFinish);

    await (await blocking.connect(owner).setBlocked(carol.address, false)).wait();
    await expect(s.game.connect(dave).claimPayout(huntId)).to.emit(s.game, "PayoutClaimed").withArgs(huntId);
    expect((await s.game.huntOf(huntId)).payoutPending).to.equal(false);
    expect(await balanceOf(s, carol)).to.equal(beforeFinish + 100n * CUSDT);
  });

  it("(f) requestReveal reverts one block before finish + revealDelay, succeeds on time, and confirmReveal stores the square once", async function () {
    const s = await deployStack(owner);
    await (await s.outfitter.connect(owner).fundBank()).wait();
    await (await s.outfitter.connect(alice).outfit()).wait();
    const huntId = await start(s, alice, 5n * CUSDT);
    await dig(s, alice, huntId, 0x37);
    await (await s.game.connect(alice).finish(huntId)).wait();

    const finishBlock = Number((await s.game.huntOf(huntId)).finishBlock);
    const onTime = finishBlock + REVEAL_DELAY;

    // A fixed gas limit skips the estimate, so the failing transaction is mined in the very next block.
    await mineTo(onTime - 2);
    await expect(s.game.connect(dave).requestReveal(huntId, { gasLimit: 1_000_000 })).to.be.revertedWithCustomError(
      s.game,
      "RevealTooEarly",
    );
    expect(await ethers.provider.getBlockNumber()).to.equal(onTime - 1);

    const treasureHandle = (await s.game.handlesOf(huntId)).treasure as Handle;
    const request = await s.game.connect(dave).requestReveal(huntId);
    await expect(request).to.emit(s.game, "RevealRequested").withArgs(huntId, treasureHandle);
    expect((await request.wait())?.blockNumber).to.equal(onTime);

    const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: treasureHandle });
    expect(clearValue).to.equal(await treasureOf(s, huntId));

    await expect(s.game.connect(dave).confirmReveal(huntId, clearValue, checkSignaturesArgs.decryptionProof))
      .to.emit(s.game, "TreasureRevealed")
      .withArgs(huntId, clearValue);
    const state = await s.game.huntOf(huntId);
    expect([state.stage, state.clearTreasure]).to.deep.equal([STAGE_REVEALED, BigInt(clearValue)]);

    await expect(
      s.game.connect(dave).confirmReveal(huntId, clearValue, checkSignaturesArgs.decryptionProof),
    ).to.be.revertedWithCustomError(s.game, "NotRevealRequested");
  });
});
