import { type Address, getAddress, isAddress } from "viem";
// Relative paths with their extension, not the "@/" alias: node's test runner has to load this file too.
import * as cusdt from "../../data/abi/cUSDT.ts";
import * as entryPoint from "../../data/abi/EntryPoint.ts";
import * as errors from "../../data/abi/errors.ts";
import * as outfitter from "../../data/abi/Outfitter.ts";
import * as sharedIsland from "../../data/abi/SharedIsland.ts";
import * as soloHunt from "../../data/abi/SoloHunt.ts";

export const CHAIN_ID = 11155111;

export const SOLO_HUNT = { address: soloHunt.address, abi: soloHunt.abi } as const;
export const OUTFITTER = { address: outfitter.address, abi: outfitter.abi } as const;
export const SHARED_ISLAND = { address: sharedIsland.address, abi: sharedIsland.abi } as const;
export const CUSDT = { address: cusdt.address, abi: cusdt.abi } as const;
export const ENTRY_POINT = { address: entryPoint.address, abi: entryPoint.abi } as const;

/** Every custom error of every contract the site touches, once per selector. Decode every revert with it. */
export const ERRORS_ABI = errors.abi;

/** The entry fee in cUSDT base units (6 decimals): 5 cUSDT, as SoloHunt.ENTRY_FEE returns it. */
export const ENTRY_FEE = 5_000_000n;

/** The price of a book on the island in cUSDT base units: 5 cUSDT, as SharedIsland.ENTRY_FEE returns it. */
export const ISLAND_ENTRY_FEE = 5_000_000n;

/** The first block worth reading game logs from. */
export const GAME_DEPLOY_BLOCK = soloHunt.deployBlock;

/** The first block worth reading the island's logs from. */
export const ISLAND_DEPLOY_BLOCK = sharedIsland.deployBlock;

const SEND_TARGETS = [SOLO_HUNT.address, OUTFITTER.address, CUSDT.address, SHARED_ISLAND.address].map((address) => getAddress(address));

/**
 * True only for the four contracts the site may send to: SoloHunt, the Outfitter, cUSDT and SharedIsland, at
 * the addresses built in from the ABI files. Anything that does not parse as an address is refused, and both
 * sides go through viem's getAddress so letter case can never decide the answer.
 */
export function isAllowedTarget(address: string): boolean {
  if (!isAddress(address, { strict: false })) return false;
  const target: Address = getAddress(address);
  return SEND_TARGETS.includes(target);
}
