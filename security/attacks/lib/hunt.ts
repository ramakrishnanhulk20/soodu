// Reading hunts from the chain, pulling every encrypted handle and every access grant out of a
// transaction's logs, and the greedy solver the paid hunt plays with.
import { type Address, type Hex, type TransactionReceipt, decodeEventLog, encodeAbiParameters, isAddressEqual, keccak256, toHex } from "viem";
import { type Chain, aclAbi, settled } from "./chain.js";

export const STAGE = ["None", "Live", "Finished", "RevealRequested", "Revealed"] as const;
export type StageName = (typeof STAGE)[number];
export const SHOVELS = 6;
export const HIT = 5;

/** `forge inspect SoloHunt storageLayout`: owner 0, pending owner and paused 1, _hunts 2, liveHuntOf 3, huntCount 4, depositsTotal 5. */
export const HUNTS_SLOT = 2n;
const TREASURE_OFFSET = 2n;
const PAID_OFFSET = 3n;
const FOUND_OFFSET = 4n;
const WINNINGS_OFFSET = 5n;

export type HuntState = {
  player: Address;
  stage: StageName;
  digs: number;
  startBlock: bigint;
  finishBlock: bigint;
  payoutPending: boolean;
  published: boolean;
  clearTreasure: number;
};

export type HuntHandles = { treasure: Hex; paid: Hex; winnings: Hex; squares: Hex[]; clues: Hex[] };

export async function huntOf(chain: Chain, huntId: bigint, blockNumber?: bigint): Promise<HuntState> {
  const raw = await chain.read<readonly [Address, number, number, bigint, bigint, boolean, boolean, number]>(
    chain.scope.game, chain.gameAbi, "huntOf", [huntId], blockNumber,
  );
  const stage = STAGE[raw[1]];
  if (stage === undefined) throw new Error(`huntOf returned an unknown stage ${raw[1]}`);
  return { player: raw[0], stage, digs: raw[2], startBlock: raw[3], finishBlock: raw[4], payoutPending: raw[5], published: raw[6], clearTreasure: raw[7] };
}

export async function handlesOf(chain: Chain, huntId: bigint, blockNumber?: bigint): Promise<HuntHandles> {
  const raw = await chain.read<readonly [Hex, Hex, Hex, readonly Hex[], readonly Hex[]]>(chain.scope.game, chain.gameAbi, "handlesOf", [huntId], blockNumber);
  return { treasure: raw[0], paid: raw[1], winnings: raw[2], squares: [...raw[3]], clues: [...raw[4]] };
}

/**
 * The found flag's handle, which no view returns, read from the hunt's storage. Trusted only when the
 * slots beside it hold exactly the treasure, paid and winnings handles the view reports.
 */
export async function foundHandle(chain: Chain, huntId: bigint, handles: HuntHandles, blockNumber?: bigint): Promise<{ found: Hex; layoutMatches: boolean }> {
  const base = BigInt(keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [huntId, HUNTS_SLOT])));
  const word = async (offset: bigint): Promise<Hex> => {
    const value = await settled("storage", () =>
      chain.publicClient.getStorageAt({ address: chain.scope.game, slot: toHex(base + offset, { size: 32 }), blockNumber }),
    );
    return (value ?? toHex(0, { size: 32 })).toLowerCase() as Hex;
  };
  const [treasure, paid, found, winnings] = await Promise.all([word(TREASURE_OFFSET), word(PAID_OFFSET), word(FOUND_OFFSET), word(WINNINGS_OFFSET)]);
  const layoutMatches = treasure === handles.treasure.toLowerCase() && paid === handles.paid.toLowerCase() && winnings === handles.winnings.toLowerCase();
  return { found, layoutMatches };
}

export function squareName(square: number): string {
  return `0x${square.toString(16).padStart(2, "0")} (column ${square & 0x0f}, row ${square >> 4})`;
}

/** A handle carries its chain id in bytes 22 to 29, its type in byte 30 and a version in byte 31. */
export function looksLikeHandle(word: Hex, chainId: number): boolean {
  if (!/^0x[0-9a-fA-F]{64}$/.test(word)) return false;
  return BigInt(`0x${word.slice(46, 62)}`) === BigInt(chainId) && word.slice(64) === "00" && BigInt(`0x${word.slice(2, 44)}`) !== 0n;
}

export const FHE_TYPE: Record<number, string> = { 0: "ebool", 2: "euint8", 3: "euint16", 4: "euint32", 5: "euint64", 6: "euint128", 7: "eaddress", 8: "euint256" };

export function handleType(handle: Hex): string {
  const code = Number.parseInt(handle.slice(62, 64), 16);
  return FHE_TYPE[code] ?? `type ${code}`;
}

export type Grant = { caller: Address; account: Address; handle: Hex };

/** Every lasting access grant a transaction made, read from Zama's access list events in its receipt. */
export function grantsIn(chain: Chain, receipt: TransactionReceipt): { grants: Grant[]; madePublic: Hex[] } {
  const grants: Grant[] = [];
  const madePublic: Hex[] = [];
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, chain.scope.hosts.acl)) continue;
    try {
      const decoded = decodeEventLog({ abi: aclAbi, data: log.data, topics: log.topics });
      if (decoded.eventName === "Allowed") {
        const args = decoded.args as { caller: Address; account: Address; handle: Hex };
        grants.push({ caller: args.caller, account: args.account, handle: args.handle.toLowerCase() as Hex });
      } else if (decoded.eventName === "AllowedForDecryption") {
        const args = decoded.args as { handlesList: readonly Hex[] };
        madePublic.push(...args.handlesList.map((h) => h.toLowerCase() as Hex));
      }
    } catch {
      // An access list event this audit does not know. It is counted by the caller, never skipped silently.
      grants.push({ caller: log.address, account: "0x0000000000000000000000000000000000000000", handle: (log.topics[0] ?? "0x") as Hex });
    }
  }
  return { grants, madePublic };
}

/** Every 32-byte word in the receipt's logs that has the shape of a handle on this chain. */
export function handlesIn(chain: Chain, receipt: TransactionReceipt): Hex[] {
  const found = new Set<Hex>();
  for (const log of receipt.logs) {
    const words: string[] = [...log.topics.slice(1)];
    for (let i = 2; i + 64 <= log.data.length; i += 64) words.push(`0x${log.data.slice(i, i + 64)}`);
    for (const word of words) {
      if (looksLikeHandle(word as Hex, chain.scope.chainId)) found.add(word.toLowerCase() as Hex);
    }
  }
  return [...found];
}

// The solver's own copy of the clue rule, for speed only. Nothing is proven with it: fairness is judged
// with the contract's clueOf.
const BAND_LIMITS = [1, 3, 6, 10];

function distance(a: number, b: number): number {
  return Math.abs((a & 0x0f) - (b & 0x0f)) + Math.abs((a >> 4) - (b >> 4));
}

export function referenceClue(treasure: number, square: number): number {
  const d = distance(treasure, square);
  if (d === 0) return HIT;
  const band = BAND_LIMITS.findIndex((limit) => d <= limit);
  return band === -1 ? 0 : HIT - 1 - band;
}

export function pickSquare(candidates: readonly number[]): number {
  const possible = new Set(candidates);
  let best = -1;
  let bestScore = Infinity;
  const counts = new Array<number>(HIT + 1);
  for (let dig = 0; dig < 256; dig++) {
    counts.fill(0);
    for (const c of candidates) counts[referenceClue(c, dig)]!++;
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

export function narrow(candidates: readonly number[], square: number, clue: number): number[] {
  return candidates.filter((c) => c !== square && referenceClue(c, square) === clue);
}
