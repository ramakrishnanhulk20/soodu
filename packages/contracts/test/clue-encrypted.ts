// Does NOT cover: SoloHunt.dig itself (the paid flag, the unpaid clue, winnings and who may dig are in test/SoloHunt.unit.ts); player inputs and their proofs, since the harness encrypts its own values; Sepolia's coprocessors; or all 65,536 pairs, because the encrypted path is sampled here and only the plain rule is exhaustive (test/clue-reference.ts).
import { expect } from "chai";
import { network } from "hardhat";
import type { ClueHarness } from "../types/ethers-contracts/index.js";

const { ethers, fhevm } = await network.create();

const CORNERS = [0x00, 0x0f, 0xf0, 0xff];
const CENTRE = 0x88;
const MAX_DISTANCE = 30;
const PAIRS_PER_DISTANCE = 10;
// C2.1 in docs/security/threat-model.md quotes this count, so a change here must change it there.
const SAMPLED_PAIRS = 323;

type Handle = `0x${string}`;
type Pair = { treasure: number; square: number };

async function deployGame() {
  const [owner] = await ethers.getSigners();
  const usdt = await ethers.deployContract("TestUSDT");
  const cusdt = await ethers.deployContract("TestCusdt", [usdt]);
  return ethers.deployContract("SoloHunt", [cusdt, usdt, 50, 96, owner.address]);
}

/** Used only to choose and count pairs, never as the expected clue: that comes from SoloHunt.clueOf. */
function distance(a: number, b: number): number {
  return Math.abs((a & 0x0f) - (b & 0x0f)) + Math.abs((a >> 4) - (b >> 4));
}

/** Every (treasure, square) pair, grouped by distance and ordered by treasure, then square. */
function pairsByDistance(): Pair[][] {
  const groups: Pair[][] = Array.from({ length: MAX_DISTANCE + 1 }, () => []);
  for (let treasure = 0; treasure < 256; treasure++) {
    for (let square = 0; square < 256; square++) groups[distance(treasure, square)]!.push({ treasure, square });
  }
  return groups;
}

/**
 * Ten pairs per distance, evenly spaced through that distance's pairs so the treasures run across the whole
 * grid, or every pair when fewer exist (distance 30 has only the four corner-to-opposite-corner pairs), plus
 * every ordered pair of the four corners and the centre, each corner and the centre dug on itself included.
 */
function sampledPairs(): Pair[] {
  const picked = new Map<number, Pair>();
  for (const group of pairsByDistance()) {
    const take = Math.min(PAIRS_PER_DISTANCE, group.length);
    for (let i = 0; i < take; i++) {
      const pair = group[Math.floor((i * group.length) / take)]!;
      picked.set(pair.treasure * 256 + pair.square, pair);
    }
  }
  const landmarks = [...CORNERS, CENTRE];
  for (const treasure of landmarks) {
    for (const square of landmarks) picked.set(treasure * 256 + square, { treasure, square });
  }
  return [...picked.values()];
}

/** The clue a version that subtracted without choosing the larger side first would give. */
function wrappingClue(treasure: number, square: number): number {
  const wrap = (a: number, b: number) => (a - b + 256) % 256;
  const d = (wrap(treasure & 0x0f, square & 0x0f) + wrap(treasure >> 4, square >> 4)) % 256;
  if (d === 0) return 5;
  if (d <= 1) return 4;
  if (d <= 3) return 3;
  if (d <= 6) return 2;
  if (d <= 10) return 1;
  return 0;
}

describe("encrypted clue (ClueHarness on the mock)", function () {
  this.timeout(900_000);

  async function setup() {
    const [user] = await ethers.getSigners();
    const harness = await ethers.deployContract("ClueHarness");
    return { user, harness, address: await harness.getAddress(), game: await deployGame() };
  }

  async function openClue(harness: ClueHarness, address: string, userAddress: string, pair: Pair) {
    const receipt = await (await harness.clue(pair.treasure, pair.square)).wait();
    if (receipt === null || receipt.status !== 1) throw new Error(`clue(${pair.treasure}, ${pair.square}) failed`);
    for (const log of receipt.logs) {
      const parsed = harness.interface.parseLog(log);
      if (parsed?.name !== "ClueComputed") continue;
      return {
        clue: await fhevm.helpers.decryptUint8({ euint8: parsed.args.clue as Handle, contractAddress: address, userAddress }),
        hit: await fhevm.helpers.decryptBool({ ebool: parsed.args.hit as Handle, contractAddress: address, userAddress }),
      };
    }
    throw new Error("clue emitted no ClueComputed event");
  }

  it("[C2.1] the encrypted clue equals clueOf for every distance from 0 to 30", async function () {
    const { user, harness, address, game } = await setup();
    const available = pairsByDistance().map((group) => group.length);
    const pairs = sampledPairs();
    const perDistance = new Array<number>(MAX_DISTANCE + 1).fill(0);
    const mismatches: string[] = [];

    for (const pair of pairs) {
      const opened = await openClue(harness, address, user.address, pair);
      const expected = Number(await game.clueOf(pair.treasure, pair.square));
      const d = distance(pair.treasure, pair.square);
      perDistance[d]!++;
      if (opened.clue !== expected || opened.hit !== (d === 0)) {
        mismatches.push(`(${pair.treasure}, ${pair.square}) clue ${opened.clue} hit ${opened.hit}, clueOf ${expected}`);
      }
    }

    expect(mismatches).to.deep.equal([]);
    expect(pairs.length).to.equal(SAMPLED_PAIRS);
    for (let d = 0; d <= MAX_DISTANCE; d++) {
      expect(perDistance[d], `pairs at distance ${d}`).to.be.at.least(Math.min(PAIRS_PER_DISTANCE, available[d]!));
    }
    const landmarks = [...CORNERS, CENTRE];
    for (const treasure of landmarks) {
      for (const square of landmarks) {
        expect(pairs.some((p) => p.treasure === treasure && p.square === square), `pair (${treasure}, ${square})`).to.equal(true);
      }
    }
  });

  it("[C2.2] no axis difference wraps: pairs where each axis difference is 15 in both directions", async function () {
    const { user, harness, address, game } = await setup();
    // Treasure above and below the square on each axis: (0x0f, 0xf0) and (0xf0, 0x0f) go up 15 on one axis
    // and down 15 on the other, so a wrapping subtraction would add them to 256, which a byte holds as 0.
    const pairs: Pair[] = CORNERS.map((corner) => ({ treasure: corner, square: 0xff ^ corner }));
    expect(pairs.filter((p) => wrappingClue(p.treasure, p.square) === 5).length).to.equal(2);

    for (const pair of pairs) {
      expect(Math.abs((pair.treasure & 0x0f) - (pair.square & 0x0f))).to.equal(15);
      expect(Math.abs((pair.treasure >> 4) - (pair.square >> 4))).to.equal(15);
      const opened = await openClue(harness, address, user.address, pair);
      expect(Number(await game.clueOf(pair.treasure, pair.square))).to.equal(0);
      expect(opened.clue, `clue for (${pair.treasure}, ${pair.square})`).to.equal(0);
      expect(opened.hit, `hit for (${pair.treasure}, ${pair.square})`).to.equal(false);
    }
  });
});
