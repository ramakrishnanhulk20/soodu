import type { Address, PublicClient } from "viem";
// Straight from the ABI file rather than contracts.ts, whose "@/" imports node's test runner cannot resolve.
import { abi as soloHuntAbi, address as SOLO_HUNT_ADDRESS } from "../../data/abi/SoloHunt.ts";
import { TEAM_WALLETS } from "../../data/team.ts";

/**
 * The landing page's hunt log: every number and row comes from the game contract at one block, read in the
 * visitor's browser. Nothing here is cached, typed in or served by this site (manual 6j).
 */

export type LoggedHunt = { huntId: bigint; player: Address; stage: number; digs: number; published: boolean };

/**
 * open: still being played, or abandoned before its finish. sealed: finished, treasure not revealed yet.
 * revealed: the treasure is public, the digs are not. published: everything is public and can be checked.
 */
export type HuntStatus = "open" | "sealed" | "revealed" | "published";

export type HuntLog = {
  /** The block every number was read at. */
  block: bigint;
  total: number;
  published: number;
  /** Hunts that still hold something nobody can read: every hunt that is not published. */
  sealed: number;
  /** Finished hunts whose player is not one of the team's own wallets. */
  outside: number;
  /** The newest published hunt with at least one dig: the one worth checking first. Null when there is none. */
  featured: bigint | null;
  /** Newest first. */
  rows: (LoggedHunt & { status: HuntStatus })[];
};

const SOLO_HUNT = { address: SOLO_HUNT_ADDRESS, abi: soloHuntAbi } as const;
/** One multicall carries this many huntOf reads. */
const CHUNK = 200;
/** The counts cover at most this many of the newest hunts; the page says so if the game ever outgrows it. */
export const COUNTED_AT_MOST = 1_000;

export function statusOf(hunt: Pick<LoggedHunt, "stage" | "published">): HuntStatus {
  if (hunt.published) return "published";
  if (hunt.stage >= 3) return "revealed";
  return hunt.stage === 2 ? "sealed" : "open";
}

/** The counts and the newest `shown` rows from every hunt read. `hunts` may be in any order. */
export function summarize(hunts: readonly LoggedHunt[], block: bigint, shown: number, team: readonly string[] = TEAM_WALLETS): HuntLog {
  const newestFirst = [...hunts].sort((a, b) => (a.huntId < b.huntId ? 1 : a.huntId > b.huntId ? -1 : 0));
  const published = newestFirst.filter((hunt) => hunt.published).length;
  // Addresses come back from the chain in mixed case, so both sides are compared in lower case.
  const ours = new Set(team.map((wallet) => wallet.toLowerCase()));
  return {
    block,
    total: newestFirst.length,
    published,
    sealed: newestFirst.length - published,
    outside: newestFirst.filter((hunt) => hunt.stage >= 2 && !ours.has(hunt.player.toLowerCase())).length,
    featured: newestFirst.find((hunt) => hunt.published && hunt.digs > 0)?.huntId ?? null,
    rows: newestFirst.slice(0, shown).map((hunt) => ({ ...hunt, status: statusOf(hunt) })),
  };
}

/** Reads the hunt count and every hunt (the newest COUNTED_AT_MOST at most) at one block. */
export async function readHuntLog(client: PublicClient, shown: number): Promise<HuntLog> {
  const block = await client.getBlockNumber({ cacheTime: 0 });
  const huntCount = await client.readContract({ ...SOLO_HUNT, functionName: "huntCount", blockNumber: block });
  const first = huntCount > BigInt(COUNTED_AT_MOST) ? huntCount - BigInt(COUNTED_AT_MOST) + 1n : 1n;
  const ids: bigint[] = [];
  for (let id = huntCount; id >= first; id--) ids.push(id);
  const hunts: LoggedHunt[] = [];
  for (let at = 0; at < ids.length; at += CHUNK) {
    const slice = ids.slice(at, at + CHUNK);
    const answers = await client.multicall({
      contracts: slice.map((id) => ({ ...SOLO_HUNT, functionName: "huntOf", args: [id] }) as const),
      allowFailure: false,
      blockNumber: block,
    });
    slice.forEach((huntId, i) => {
      const [player, stage, digs, , , , published] = answers[i] as readonly [Address, number, number, bigint, bigint, boolean, boolean, number];
      hunts.push({ huntId, player, stage, digs, published });
    });
  }
  return summarize(hunts, block, shown);
}
