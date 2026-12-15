// Does NOT cover: Sepolia or Zama's real cUSDT, most revert paths, the access-list audit, pause, rescue, a deferred payout, fuzzing, leak tests or compute limits.
import { expect } from "chai";
import { network } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type { SharedIsland, TestCusdt, TestUSDT } from "../types/ethers-contracts/index.js";

const { ethers, fhevm } = await network.create();

const REVEAL_DELAY = 96;
const CUSDT = 1_000_000n;
const POT_SHARE = 4_500_000n;
const NEXT_SHARE = 500_000n;
const STAGE_OPEN = 1n;
const STAGE_WON = 2n;
const STAGE_REVEALED = 4n;

type Handle = `0x${string}`;
type Stack = { usdt: TestUSDT; cusdt: TestCusdt; island: SharedIsland; cusdtAddress: string; islandAddress: string };

async function deployStack(owner: HardhatEthersSigner): Promise<Stack> {
  const usdt = await ethers.deployContract("TestUSDT");
  const cusdt = await ethers.deployContract("TestCusdt", [await usdt.getAddress()]);
  const island = await ethers.deployContract("SharedIsland", [cusdt, usdt, REVEAL_DELAY, owner.address]);
  return { usdt, cusdt, island, cusdtAddress: await cusdt.getAddress(), islandAddress: await island.getAddress() };
}

/** Gives `player` test cUSDT the way a wallet gets it: mint the plain token, then wrap it. */
async function outfit(stack: Stack, player: HardhatEthersSigner, amount: bigint): Promise<void> {
  await (await stack.usdt.mint(player.address, amount)).wait();
  await (await stack.usdt.connect(player).approve(stack.cusdtAddress, amount)).wait();
  await (await stack.cusdt.connect(player).wrap(player.address, amount)).wait();
}

async function balanceOf(stack: Stack, player: HardhatEthersSigner): Promise<bigint> {
  const handle = (await stack.cusdt.confidentialBalanceOf(player.address)) as Handle;
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: stack.cusdtAddress, userAddress: player.address });
}

async function heldBy(stack: Stack, account: string): Promise<bigint> {
  const handle = (await stack.cusdt.confidentialBalanceOf(account)) as Handle;
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.cleartextDb.readUint64({ euint64: handle });
}

/** Buys a book with `amount` and returns its id. */
async function enter(stack: Stack, player: HardhatEthersSigner, amount: bigint): Promise<bigint> {
  const input = await fhevm.helpers.encryptUint64({ value: amount, contractAddress: stack.cusdtAddress, userAddress: player.address });
  const tx = await stack.cusdt
    .connect(player)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](stack.islandAddress, input.externalEuint64, input.inputProof, "0x");
  await expect(tx).to.emit(stack.island, "BookBought");
  return stack.island.bookCount();
}

async function dig(stack: Stack, player: HardhatEthersSigner, bookId: bigint, square: number): Promise<{ clue: Handle; marker: Handle }> {
  const input = await fhevm.helpers.encryptUint8({ value: square, contractAddress: stack.islandAddress, userAddress: player.address });
  const receipt = await (await stack.island.connect(player).dig(bookId, input.externalEuint8, input.inputProof)).wait();
  if (receipt === null || receipt.status !== 1) throw new Error("dig was not mined successfully");
  for (const log of receipt.logs) {
    if (log.address !== stack.islandAddress) continue;
    const parsed = stack.island.interface.parseLog(log);
    if (parsed?.name === "Dug") return { clue: parsed.args.clue as Handle, marker: parsed.args.marker as Handle };
  }
  throw new Error("dig emitted no Dug event");
}

async function openClue(stack: Stack, player: HardhatEthersSigner, clue: Handle): Promise<number> {
  return fhevm.helpers.decryptUint8({ euint8: clue, contractAddress: stack.islandAddress, userAddress: player.address });
}

/** The round's pot, read the way any visitor reads it: Zama's public decryption. */
async function publicPot(stack: Stack, roundId: bigint): Promise<bigint> {
  const { pot } = await stack.island.roundHandlesOf(roundId);
  return BigInt((await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: pot as Handle })).clearValue);
}

async function publicMarker(handle: Handle): Promise<{ value: bigint; proof: string }> {
  const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint32WithSignatures({ euint32: handle });
  return { value: BigInt(clearValue), proof: checkSignaturesArgs.decryptionProof };
}

async function treasureOf(stack: Stack, roundId: bigint): Promise<number> {
  return fhevm.cleartextDb.readUint8({ euint8: (await stack.island.roundHandlesOf(roundId)).treasure as Handle });
}

async function mineTo(target: number): Promise<void> {
  const latest = await ethers.provider.getBlockNumber();
  if (target <= latest) throw new Error(`already at block ${latest}, cannot mine to ${target}`);
  await ethers.provider.send("hardhat_mine", [`0x${(target - latest).toString(16)}`]);
  expect(await ethers.provider.getBlockNumber()).to.equal(target);
}

describe("SharedIsland smoke", function () {
  this.timeout(600_000);

  let owner: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;
  let dave: HardhatEthersSigner;

  before(async function () {
    [owner, alice, bob, carol, dave] = await ethers.getSigners();
  });

  it("(a) openRound opens round 1 with an empty pot and marker that anyone can read, and refuses a second open", async function () {
    const s = await deployStack(owner);
    expect(await s.island.openRoundId()).to.equal(0n);

    await expect(s.island.connect(dave).openRound()).to.emit(s.island, "RoundOpened");
    expect(await s.island.openRoundId()).to.equal(1n);
    expect((await s.island.roundOf(1n)).stage).to.equal(STAGE_OPEN);
    expect(await publicPot(s, 1n)).to.equal(0n);
    expect((await publicMarker((await s.island.roundHandlesOf(1n)).marker as Handle)).value).to.equal(0n);

    await expect(s.island.connect(dave).openRound()).to.be.revertedWithCustomError(s.island, "RoundAlreadyOpen");
  });

  it("(b) a counted book finds the treasure, a stranger settles, the finder gets the pot and round 2 opens on the set-aside tenth", async function () {
    const s = await deployStack(owner);
    await (await s.island.openRound()).wait();
    await outfit(s, alice, 20n * CUSDT);

    const book = await enter(s, alice, 5n * CUSDT);
    expect(await balanceOf(s, alice)).to.equal(15n * CUSDT);
    expect(await heldBy(s, s.islandAddress)).to.equal(5n * CUSDT);
    expect(await publicPot(s, 1n)).to.equal(POT_SHARE);
    expect(await fhevm.cleartextDb.readUint64({ euint64: (await s.island.nextPotHandle()) as Handle })).to.equal(NEXT_SHARE);

    const treasure = await treasureOf(s, 1n);
    const miss = treasure ^ 0xff;
    const first = await dig(s, alice, book, miss);
    expect(await openClue(s, alice, first.clue)).to.equal(Number(await s.island.clueOf(treasure, miss)));
    expect((await publicMarker(first.marker)).value).to.equal(0n);

    const second = await dig(s, alice, book, treasure);
    expect(await openClue(s, alice, second.clue)).to.equal(5);
    const won = await publicMarker(second.marker);
    expect(won.value).to.equal(book);

    await expect(s.island.connect(dave).settle(book, 1, won.value, won.proof))
      .to.emit(s.island, "RoundWon")
      .withArgs(1n, book, alice.address, false)
      .and.to.emit(s.island, "RoundOpened");

    expect(await balanceOf(s, alice)).to.equal(15n * CUSDT + POT_SHARE);
    expect(await balanceOf(s, dave)).to.equal(0n);
    const round = await s.island.roundOf(1n);
    expect([round.stage, round.winner, round.winningBook]).to.deep.equal([STAGE_WON, alice.address, book]);
    expect(await s.island.openRoundId()).to.equal(2n);
    expect(await publicPot(s, 2n)).to.equal(NEXT_SHARE);
    expect(await heldBy(s, s.islandAddress)).to.equal(NEXT_SHARE);

    await expect(s.island.connect(dave).settle(book, 1, won.value, won.proof)).to.be.revertedWithCustomError(s.island, "RoundNotOpen");
  });

  it("(c) a book bought with 4 cUSDT is refunded, gets the constant clue on the treasure square itself, and never moves the marker", async function () {
    const s = await deployStack(owner);
    await (await s.island.openRound()).wait();
    await outfit(s, bob, 20n * CUSDT);

    const book = await enter(s, bob, 4n * CUSDT);
    expect(await balanceOf(s, bob)).to.equal(20n * CUSDT);
    expect(await publicPot(s, 1n)).to.equal(0n);

    const treasure = await treasureOf(s, 1n);
    const onIt = await dig(s, bob, book, treasure);
    expect(await openClue(s, bob, onIt.clue)).to.equal(7);
    const marker = await publicMarker(onIt.marker);
    expect(marker.value).to.equal(0n);

    await expect(s.island.connect(bob).settle(book, 0, 0, marker.proof)).to.be.revertedWithCustomError(s.island, "NotWon");
    await expect(s.island.connect(bob).settle(book, 0, book, marker.proof)).to.be.revert(ethers);
    expect((await s.island.roundOf(1n)).stage).to.equal(STAGE_OPEN);
  });

  it("(d) the first counted hit wins: a second hit changes nothing, a fee sent after the winning dig comes back, and a later marker settles for the first finder", async function () {
    const s = await deployStack(owner);
    await (await s.island.openRound()).wait();
    for (const player of [alice, bob, carol]) await outfit(s, player, 20n * CUSDT);

    const aliceBook = await enter(s, alice, 5n * CUSDT);
    const bobBook = await enter(s, bob, 5n * CUSDT);
    expect(await publicPot(s, 1n)).to.equal(2n * POT_SHARE);

    const treasure = await treasureOf(s, 1n);
    await dig(s, alice, aliceBook, treasure);
    const bobDig = await dig(s, bob, bobBook, treasure);
    expect(await openClue(s, bob, bobDig.clue)).to.equal(5);

    const carolBook = await enter(s, carol, 5n * CUSDT);
    expect(await balanceOf(s, carol)).to.equal(20n * CUSDT);
    expect(await publicPot(s, 1n)).to.equal(2n * POT_SHARE);
    const carolDig = await dig(s, carol, carolBook, treasure ^ 0x01);
    expect(await openClue(s, carol, carolDig.clue)).to.equal(7);

    const later = await publicMarker(carolDig.marker);
    expect(later.value).to.equal(aliceBook);
    await expect(s.island.connect(carol).settle(carolBook, 0, later.value, later.proof))
      .to.emit(s.island, "RoundWon")
      .withArgs(1n, aliceBook, alice.address, false);

    expect(await balanceOf(s, alice)).to.equal(15n * CUSDT + 2n * POT_SHARE);
    expect(await balanceOf(s, bob)).to.equal(15n * CUSDT);
    expect(await publicPot(s, 2n)).to.equal(2n * NEXT_SHARE);
    expect(await heldBy(s, s.islandAddress)).to.equal(2n * NEXT_SHARE);
  });

  it("(e) a settled round's treasure is revealed only after the delay, recorded once, and a player can then publish a book", async function () {
    const s = await deployStack(owner);
    await (await s.island.openRound()).wait();
    await outfit(s, alice, 20n * CUSDT);
    const book = await enter(s, alice, 5n * CUSDT);
    const treasure = await treasureOf(s, 1n);
    const found = await dig(s, alice, book, treasure);
    const won = await publicMarker(found.marker);

    await expect(s.island.connect(alice).publish(book)).to.be.revertedWithCustomError(s.island, "NotRevealed");
    await expect(s.island.connect(dave).requestReveal(1n)).to.be.revertedWithCustomError(s.island, "NotSettled");
    await (await s.island.connect(alice).settle(book, 0, won.value, won.proof)).wait();

    const onTime = Number((await s.island.roundOf(1n)).settleBlock) + REVEAL_DELAY;
    // A fixed gas limit skips the estimate, so the failing transaction is mined in the very next block.
    await mineTo(onTime - 2);
    await expect(s.island.connect(dave).requestReveal(1n, { gasLimit: 1_000_000 })).to.be.revertedWithCustomError(s.island, "RevealTooEarly");
    expect(await ethers.provider.getBlockNumber()).to.equal(onTime - 1);

    const treasureHandle = (await s.island.roundHandlesOf(1n)).treasure as Handle;
    await expect(s.island.connect(dave).requestReveal(1n)).to.emit(s.island, "RevealRequested").withArgs(1n, treasureHandle);
    const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: treasureHandle });
    expect(clearValue).to.equal(treasure);

    await expect(s.island.connect(dave).confirmReveal(1n, clearValue, checkSignaturesArgs.decryptionProof))
      .to.emit(s.island, "TreasureRevealed")
      .withArgs(1n, clearValue);
    const round = await s.island.roundOf(1n);
    expect([round.stage, round.clearTreasure]).to.deep.equal([STAGE_REVEALED, BigInt(clearValue)]);
    await expect(s.island.connect(dave).confirmReveal(1n, clearValue, checkSignaturesArgs.decryptionProof)).to.be.revertedWithCustomError(
      s.island,
      "NotRevealRequested",
    );

    await expect(s.island.connect(alice).publish(book)).to.emit(s.island, "BookPublished").withArgs(book);
    const handles = await s.island.bookHandlesOf(book);
    expect((await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: handles.squares[0] as Handle })).clearValue).to.equal(treasure);
    expect((await fhevm.helpers.decryptPublicUint8WithSignatures({ euint8: handles.clues[0] as Handle })).clearValue).to.equal(5);
  });
});
