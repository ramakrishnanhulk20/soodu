// Reading a SoloHunt hunt from the chain, and the greedy dig solver the prove-it hunt plays with.
import { type Abi, type Address, type Hex, type PublicClient, encodeAbiParameters, keccak256, toHex } from "viem";
import { settled } from "./chain.js";

export const STAGE = ["None", "Live", "Finished", "RevealRequested", "Revealed"] as const;
export const SHOVELS = 6;
export const HIT = 5;

/** `_hunts` sits after Ownable's owner and Ownable2Step's pending owner (Pausable's flag packs into slot 1). */
const HUNTS_SLOT = 2n;
const TREASURE_OFFSET = 2n;
const PAID_OFFSET = 3n;
const FOUND_OFFSET = 4n;
const WINNINGS_OFFSET = 5n;

export type HuntState = {
  player: Address;
  stage: (typeof STAGE)[number];
  digs: number;
  startBlock: bigint;
  finishBlock: bigint;
  payoutPending: boolean;
  published: boolean;
  clearTreasure: number;
};

export type HuntHandles = { treasure: Hex; paid: Hex; winnings: Hex; squares: Hex[]; clues: Hex[] };

export async function huntOf(publicClient: PublicClient, game: Address, abi: Abi, huntId: bigint, blockNumber?: bigint): Promise<HuntState> {
  const raw = (await settled("huntOf", () =>
    publicClient.readContract({ address: game, abi, functionName: "huntOf", args: [huntId], blockNumber }),
  )) as readonly [Address, number, number, bigint, bigint, boolean, boolean, number];
  const stage = STAGE[raw[1]];
  if (stage === undefined) throw new Error(`huntOf returned an unknown stage ${raw[1]}`);
  return {
    player: raw[0],
    stage,
    digs: raw[2],
    startBlock: raw[3],
    finishBlock: raw[4],
    payoutPending: raw[5],
    published: raw[6],
    clearTreasure: raw[7],
  };
}

export async function handlesOf(publicClient: PublicClient, game: Address, abi: Abi, huntId: bigint, blockNumber?: bigint): Promise<HuntHandles> {
  const raw = (await settled("handlesOf", () =>
    publicClient.readContract({ address: game, abi, functionName: "handlesOf", args: [huntId], blockNumber }),
  )) as readonly [Hex, Hex, Hex, readonly Hex[], readonly Hex[]];
  return { treasure: raw[0], paid: raw[1], winnings: raw[2], squares: [...raw[3]], clues: [...raw[4]] };
}

/**
 * The found flag's handle, which no view returns, read from the hunt's storage. The slot arithmetic is
 * trusted only when the neighbouring slots hold exactly the treasure, paid and winnings handles.
 */
export async function foundHandle(
  publicClient: PublicClient,
  game: Address,
  huntId: bigint,
  handles: HuntHandles,
  blockNumber: bigint,
): Promise<{ found: Hex; layoutMatches: boolean }> {
  const base = BigInt(keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [huntId, HUNTS_SLOT])));
  const word = async (offset: bigint): Promise<Hex> => {
    const value = await settled("storage", () => publicClient.getStorageAt({ address: game, slot: toHex(base + offset, { size: 32 }), blockNumber }));
    return (value ?? toHex(0, { size: 32 })).toLowerCase() as Hex;
  };
  const [treasure, paid, found, winnings] = await Promise.all([
    word(TREASURE_OFFSET),
    word(PAID_OFFSET),
    word(FOUND_OFFSET),
    word(WINNINGS_OFFSET),
  ]);
  const layoutMatches =
    treasure === handles.treasure.toLowerCase() && paid === handles.paid.toLowerCase() && winnings === handles.winnings.toLowerCase();
  return { found, layoutMatches };
}

export function squareName(square: number): string {
  return `0x${square.toString(16).padStart(2, "0")} (column ${square & 0x0f}, row ${square >> 4})`;
}

// The solver's own copy of the clue rule, kept only for speed: it scores 256 squares against every
// remaining candidate per dig. Nothing is proven with it. prove-reveal judges fairness with the
// contract's clueOf, so a drift here can only make the solver dig worse squares or report a surprise.
const BAND_LIMITS = [1, 3, 6, 10];

function distance(a: number, b: number): number {
  return Math.abs((a & 0x0f) - (b & 0x0f)) + Math.abs((a >> 4) - (b >> 4));
}

function clueFor(treasure: number, square: number): number {
  const d = distance(treasure, square);
  if (d === 0) return HIT;
  const band = BAND_LIMITS.findIndex((limit) => d <= limit);
  return band === -1 ? 0 : HIT - 1 - band;
}

/**
 * The greedy pick: the square that minimises the expected number of treasure
 * squares still possible after the dig (a hit leaves none), with half a square of credit when the dig
 * could itself be the treasure. Ties go to the lowest square.
 */
export function pickSquare(candidates: readonly number[]): number {
  const possible = new Set(candidates);
  let best = -1;
  let bestScore = Infinity;
  const counts = new Array<number>(HIT + 1);
  for (let dig = 0; dig < 256; dig++) {
    counts.fill(0);
    for (const c of candidates) counts[clueFor(c, dig)]!++;
    let score = 0;
    for (let level = 0; level < HIT; level++) score += counts[level]! * counts[level]!;
    score = score / candidates.length - (possible.has(dig) ? 0.5 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = dig;
    }
  }
  return best;
}

/** The candidates still possible after `square` gave `clue` and was not the treasure. */
export function narrow(candidates: readonly number[], square: number, clue: number): number[] {
  return candidates.filter((c) => c !== square && clueFor(c, square) === clue);
}
