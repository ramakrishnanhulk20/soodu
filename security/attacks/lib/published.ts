// Reading a published hunt the way anyone can: every value the player made public is fetched through the
// SDK in one request, and the key holders' signatures over exactly those handles and values are checked by
// an eth_call to Zama's KMSVerifier before any of them is used. Nothing is taken on the relayer's word.
// The public values and their proof are kept in security/results/published.json so the scripts that need
// them ask the relayer once; every reader checks the kept proof on chain again.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Hex, parseAbiItem } from "viem";
import type { Campaign } from "./campaign.js";
import { handlesOf, huntOf } from "./hunt.js";
import { keyHoldersSigned, openPublicly } from "./zama.js";

const CACHE_PATH = fileURLToPath(new URL("../../results/published.json", import.meta.url));

type Kept = { handles: Hex[]; values: string[]; proof: Hex };

export type PublishedHunt = {
  huntId: bigint;
  player: string;
  /** Stored by confirmReveal only after FHE.checkSignatures accepted the key holders' proof on chain. */
  treasure: number;
  digs: { square: number; clue: number; squareHandle: Hex }[];
  paid: boolean;
  winnings: bigint;
  signed: boolean;
  detail: string;
};

/** Undefined unless the hunt is revealed and published. */
export async function readPublished(c: Campaign, huntId: bigint): Promise<PublishedHunt | undefined> {
  const { chain } = c;
  const state = await huntOf(chain, huntId);
  if (state.stage !== "Revealed" || !state.published) return undefined;
  const handles = await handlesOf(chain, huntId);
  const squares = handles.squares.slice(0, state.digs);
  const clues = handles.clues.slice(0, state.digs);
  const all: Hex[] = [...squares, ...clues, handles.paid, handles.winnings];
  const key = `${chain.scope.game.toLowerCase()}:${huntId}`;
  const cache = existsSync(CACHE_PATH) ? (JSON.parse(readFileSync(CACHE_PATH, "utf8")) as Record<string, Kept>) : {};
  let kept = cache[key];
  if (kept === undefined || kept.handles.join() !== all.join()) {
    const opened = await openPublicly(c.sdk, `the published values of hunt ${huntId}`, all);
    kept = { handles: all, values: opened.values.map(String), proof: opened.proof };
    const latest = existsSync(CACHE_PATH) ? (JSON.parse(readFileSync(CACHE_PATH, "utf8")) as Record<string, Kept>) : {};
    latest[key] = kept;
    writeFileSync(CACHE_PATH, `${JSON.stringify(latest, null, 2)}\n`, "utf8");
  }
  const values = kept.values.map(BigInt);
  const verdict = await keyHoldersSigned(chain, all, values, kept.proof);
  return {
    huntId,
    player: state.player,
    treasure: state.clearTreasure,
    digs: squares.map((squareHandle, index) => ({ square: Number(values[index]), clue: Number(values[squares.length + index]), squareHandle })),
    paid: values[all.length - 2] === 1n,
    winnings: values[all.length - 1]!,
    signed: verdict.ok,
    detail: verdict.detail,
  };
}

/** Every hunt on the game that is revealed and published, the wallet's own and everyone else's. */
export async function allPublished(c: Campaign): Promise<PublishedHunt[]> {
  const { chain } = c;
  const head = await chain.head();
  const logs = await chain.publicClient.getLogs({
    address: chain.scope.game,
    event: parseAbiItem("event HuntPublished(uint256 indexed huntId)"),
    fromBlock: chain.scope.gameBlock,
    toBlock: head,
  });
  const hunts: PublishedHunt[] = [];
  for (const log of logs) {
    const hunt = await readPublished(c, log.args.huntId as bigint);
    if (hunt) hunts.push(hunt);
  }
  return hunts;
}
