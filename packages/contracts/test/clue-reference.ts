// Does NOT cover: the encrypted clue, which is sampled, not exhaustive (323 pairs in test/clue-encrypted.ts); Sepolia; or gas. Only the plain rule.
import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function deployGame() {
  const [owner] = await ethers.getSigners();
  const usdt = await ethers.deployContract("TestUSDT");
  const cusdt = await ethers.deployContract("TestCusdt", [usdt]);
  return ethers.deployContract("SoloHunt", [cusdt, usdt, 50, 96, owner.address]);
}

/** A square is one byte: column in the low 4 bits, row in the high 4 bits. */
function encodeSquare(column: number, row: number): number {
  return (row << 4) | column;
}

/** The written clue rule from the design. Every other copy is checked against this one. */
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

describe("clue reference", function () {
  this.timeout(600_000);

  it("encodes column 3, row 10 as 0xA3 and the contract reads it the same way", async function () {
    const game = await deployGame();
    const square = encodeSquare(3, 10);
    expect(square).to.equal(0xa3);
    expect(await game.clueOf(square, encodeSquare(3, 0))).to.equal(1n);
    expect(await game.clueOf(square, encodeSquare(0, 10))).to.equal(3n);
    expect(await game.clueOf(square, encodeSquare(4, 10))).to.equal(4n);
  });

  it("the plain rule is exhaustive: SoloHunt.clueOf matches the JS reference for all 65,536 (treasure, square) pairs (the encrypted path is sampled elsewhere)", async function () {
    const game = await deployGame();
    let mismatches = 0;
    let checked = 0;
    for (let treasure = 0; treasure < 256; treasure++) {
      const onChain = await Promise.all(
        Array.from({ length: 256 }, (_, square) => game.clueOf(treasure, square)),
      );
      for (let square = 0; square < 256; square++) {
        if (Number(onChain[square]) !== referenceClue(treasure, square)) mismatches++;
        checked++;
      }
    }
    expect(checked).to.equal(65_536);
    expect(mismatches).to.equal(0);
  });
});
