// Does NOT cover: Zama's live mock USDT and cUSDT on Sepolia or their 1,000,000-token mint cap (the fork tests do), the constructor checks (SoloHunt.unit.ts does), or the game beyond its deposit total.
import { expect } from "chai";
import { network } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import type { Outfitter, SoloHunt, TestCusdt, TestUSDT } from "../types/ethers-contracts/index.js";

const { ethers, fhevm } = await network.create();

const CUSDT = 1_000_000n;
const OUTFIT = 100n * CUSDT;
const BANK = 100_000n * CUSDT;
/** The lifetime deposit cap the game used to have. */
const TEN_MILLION = 10_000_000n * CUSDT;

type Handle = `0x${string}`;
type Signer = HardhatEthersSigner;
type Stack = { usdt: TestUSDT; cusdt: TestCusdt; game: SoloHunt; outfitter: Outfitter; cusdtAddress: string; gameAddress: string; outfitterAddress: string };

async function deployStack(owner: Signer): Promise<Stack> {
  const usdt = await ethers.deployContract("TestUSDT");
  const cusdt = await ethers.deployContract("TestCusdt", [usdt]);
  const game = await ethers.deployContract("SoloHunt", [cusdt, usdt, 50, 96, owner.address]);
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

/** [C10.1] Nothing is left with the Outfitter: no mock USDT, no cUSDT, no open approval. */
async function expectHoldsNothing(s: Stack): Promise<void> {
  expect(await s.usdt.balanceOf(s.outfitterAddress)).to.equal(0n);
  expect(await heldBy(s, s.outfitterAddress)).to.equal(0n);
  expect(await s.usdt.allowance(s.outfitterAddress, s.cusdtAddress)).to.equal(0n);
  expect(await s.usdt.allowance(s.outfitterAddress, s.gameAddress)).to.equal(0n);
}

describe("Outfitter unit [C10.1]", function () {
  this.timeout(600_000);

  let owner: Signer;
  let alice: Signer;
  let bob: Signer;

  before(async function () {
    [owner, alice, bob] = await ethers.getSigners();
  });

  it("is fixed to the two tokens and the game it was built with, and to the two amounts", async function () {
    const s = await deployStack(owner);
    expect([await s.outfitter.usdt(), await s.outfitter.cusdt(), await s.outfitter.game()]).to.deep.equal([
      await s.usdt.getAddress(),
      s.cusdtAddress,
      s.gameAddress,
    ]);
    expect([await s.outfitter.OUTFIT_AMOUNT(), await s.outfitter.BANK_AMOUNT()]).to.deep.equal([OUTFIT, BANK]);
  });

  it("outfit gives the caller exactly 100 cUSDT and emits Outfitted, every time, holding nothing after", async function () {
    const s = await deployStack(owner);
    const supply = await s.usdt.totalSupply();
    for (const [player, calls] of [
      [alice, 3],
      [bob, 1],
    ] as const) {
      for (let i = 1; i <= calls; i++) {
        await expect(s.outfitter.connect(player).outfit()).to.emit(s.outfitter, "Outfitted").withArgs(player.address);
        expect(await balanceOf(s, player), `call ${i}`).to.equal(BigInt(i) * OUTFIT);
        await expectHoldsNothing(s);
      }
    }
    expect(await s.usdt.totalSupply()).to.equal(supply + 4n * OUTFIT);
    expect(await s.usdt.balanceOf(s.cusdtAddress)).to.equal(4n * OUTFIT);
  });

  it("fundBank adds exactly 100,000 cUSDT to the bank and emits BankFunded and Funded, every time, holding nothing after", async function () {
    const s = await deployStack(owner);
    for (const [i, funder] of [alice, bob, alice].entries()) {
      await expect(s.outfitter.connect(funder).fundBank())
        .to.emit(s.outfitter, "BankFunded")
        .withArgs(funder.address)
        .and.to.emit(s.game, "Funded")
        .withArgs(s.outfitterAddress, BANK);
      const expected = BigInt(i + 1) * BANK;
      expect([await s.game.depositsTotal(), await heldBy(s, s.gameAddress)], `call ${i + 1}`).to.deep.equal([expected, expected]);
      expect(await s.game.capacityLeft()).to.equal(BigInt(i + 1) * 1_000n);
      await expectHoldsNothing(s);
    }
    expect(await balanceOf(s, alice)).to.equal(0n);
  });

  it("fundBank keeps working after 100 calls (10,000,000 cUSDT) and holds nothing", async function () {
    const s = await deployStack(owner);
    const calls = 101n;
    for (let i = 1n; i < calls; i++) await (await s.outfitter.connect(alice).fundBank()).wait();
    expect(await s.game.depositsTotal()).to.equal(TEN_MILLION);
    await expect(s.outfitter.connect(bob).fundBank()).to.emit(s.game, "Funded").withArgs(s.outfitterAddress, BANK);
    expect(await s.game.depositsTotal()).to.equal(calls * BANK);
    await expectHoldsNothing(s);
  });
});
