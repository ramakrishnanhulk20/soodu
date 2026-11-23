// Writes deployments/sepolia-replays.json, the hunts the landing page replays: every SoloHunt hunt that is
// revealed and published, dig by dig, with each square, clue and transaction. Read only: it sends nothing
// and needs no key. The file is written only when every value of every hunt passed: one eth_call to Zama's
// KMSVerifier accepts the key holders' signatures over all of a hunt's public values, the treasure equals
// the one the game stored, every clue equals the game's own clue rule, and the winnings equal its prize
// table. No .env value or RPC URL is printed. Each hunt carries the exact proof bytes and the ordered handle
// list they cover, so anyone can rerun the KMSVerifier check from the file alone.
//
// Run from packages/contracts: npm run export:replays
// Exit codes: 0 when the file was written; 1 on any failed check or error, and then nothing is written.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Abi, type Address, type Hex, type PublicClient, createWalletClient, decodeEventLog, formatUnits, getAddress, http, isAddressEqual } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { SEPOLIA_CHAIN_ID, describe, loadAbi, loadDeployment, rpcUrl, sepoliaClient, settled, stop } from "./lib/chain.js";
import { type HuntHandles, type HuntState, handlesOf, huntOf, squareName } from "./lib/hunt.js";
import { KMS_VERIFIER, clearOf, makeSdk, verifyOnChain, withRetry } from "./lib/zama.js";

const DEPLOYMENT_PATH = fileURLToPath(new URL("../deployments/sepolia.json", import.meta.url));
const OUTPUT_PATH = fileURLToPath(new URL("../deployments/sepolia-replays.json", import.meta.url));
/** publicnode refuses wide getLogs ranges; 5,000 blocks was accepted when this was written. */
const LOG_RANGE = 5_000n;
/** The snapshot sits this far behind the head, so every node behind a load-balanced RPC already has it. */
const SNAPSHOT_DEPTH = 2n;
/**
 * The bank's capacity at deploy (1,000,000 cUSDT over the 100 cUSDT largest prize). Hunts are read one by
 * one, so past this the run stops and says so instead of grinding on.
 */
const MAX_HUNTS = 10_000n;
const HANDLE = /^0x[0-9a-f]{64}$/;

type Dig = { index: number; square: number; clue: number; squareHandle: Hex; clueHandle: Hex; txHash: Hex; block: number };
type Replay = {
  id: number;
  player: Address;
  startBlock: number;
  finishBlock: number;
  treasure: number;
  treasureHandle: Hex;
  paid: boolean;
  paidHandle: Hex;
  winnings: number;
  winningsHandle: Hex;
  firstHitIndex: number | null;
  digs: Dig[];
  txs: { start: Hex; finish: Hex; requestReveal: Hex; confirmReveal: Hex; publish: Hex };
  proofHandles: Hex[];
  decryptionProof: Hex;
  proof: { verifiedOnChain: true; kmsVerifier: Address; atBlock: number };
};
type GameEvent = { name: string; args: Record<string, unknown>; txHash: Hex; block: bigint };
type Read = <T>(functionName: string, args?: readonly unknown[], blockNumber?: bigint) => Promise<T>;

function fail(huntId: bigint, reason: string): never {
  stop(`hunt ${huntId}: ${reason}. Nothing was written.`);
}

/** A chain number the frontend reads as a JSON number, so it must survive the trip exactly. */
function asNumber(value: bigint, label: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label} ${value} does not fit a JSON number`);
  return Number(value);
}

function asHash(value: Hex, label: string): Hex {
  const lower = value.toLowerCase() as Hex;
  if (!HANDLE.test(lower)) throw new Error(`${label} ${value} is not 32 bytes of hex`);
  return lower;
}

function deployBlock(): bigint {
  const record = JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf8")) as { contracts?: { SoloHunt?: { block?: unknown } } };
  const block = record.contracts?.SoloHunt?.block;
  if (typeof block !== "number" || !Number.isSafeInteger(block) || block <= 0) stop("deployments/sepolia.json has no SoloHunt deploy block. Nothing was written.");
  return BigInt(block);
}

/**
 * The client with its simulateContract pinned to `blockNumber`. verifyOnChain makes exactly one such call,
 * so the block each proof was accepted at is known exactly and anyone can rerun the check there.
 */
function pinned(client: PublicClient, blockNumber: bigint): PublicClient {
  // viem's generic signature cannot be restated here, so the wrapper is typed loosely and passes args through.
  type Simulate = (args: Record<string, unknown>) => Promise<unknown>;
  const simulate = client.simulateContract as unknown as Simulate;
  const simulateContract: Simulate = (args) => simulate({ ...args, blockNumber });
  return { ...client, simulateContract: simulateContract as unknown as PublicClient["simulateContract"] };
}

/** Every event the game emitted in the range, read in bounded windows. A log that does not decode stops the run. */
async function gameEvents(client: PublicClient, game: Address, abi: Abi, fromBlock: bigint, toBlock: bigint): Promise<GameEvent[]> {
  const events: GameEvent[] = [];
  for (let start = fromBlock; start <= toBlock; start += LOG_RANGE) {
    const end = start + LOG_RANGE - 1n < toBlock ? start + LOG_RANGE - 1n : toBlock;
    const logs = await settled(`game logs ${start} to ${end}`, () => client.getLogs({ address: game, fromBlock: start, toBlock: end }));
    for (const log of logs) {
      if (log.blockNumber === null || log.transactionHash === null) stop(`a game log between blocks ${start} and ${end} has no block or transaction. Nothing was written.`);
      let decoded: { eventName: string; args: unknown };
      try {
        decoded = decodeEventLog({ abi, data: log.data, topics: log.topics }) as { eventName: string; args: unknown };
      } catch {
        stop(`a game log in ${log.transactionHash} does not decode with the SoloHunt ABI. Nothing was written.`);
      }
      events.push({ name: decoded.eventName, args: (decoded.args ?? {}) as Record<string, unknown>, txHash: asHash(log.transactionHash, "transaction"), block: log.blockNumber });
    }
  }
  return events;
}

type Selected = { id: bigint; hunt: HuntState; handles: HuntHandles };

/** The transactions of one hunt, each matched to the state the game holds for it. */
function huntTxs(s: Selected, events: readonly GameEvent[]) {
  const { id, hunt, handles } = s;
  const of = (name: string) => events.filter((e) => e.name === name && e.args.huntId === id);
  const one = (name: string): GameEvent => {
    const found = of(name);
    if (found.length !== 1) fail(id, `expected one ${name} event, found ${found.length}`);
    return found[0]!;
  };

  const started = one("HuntStarted");
  if (!isAddressEqual(started.args.player as Address, hunt.player) || started.block !== hunt.startBlock) {
    fail(id, `HuntStarted (player ${String(started.args.player)}, block ${started.block}) does not match the stored player and start block ${hunt.startBlock}`);
  }
  const finished = one("HuntFinished");
  if (!isAddressEqual(finished.args.player as Address, hunt.player) || finished.block !== hunt.finishBlock) {
    fail(id, `HuntFinished (player ${String(finished.args.player)}, block ${finished.block}) does not match the stored player and finish block ${hunt.finishBlock}`);
  }
  const requested = one("RevealRequested");
  if (String(requested.args.treasure).toLowerCase() !== handles.treasure.toLowerCase()) fail(id, "RevealRequested carries a treasure handle other than the stored one");
  const revealed = one("TreasureRevealed");
  if (Number(revealed.args.square) !== hunt.clearTreasure) fail(id, `TreasureRevealed says square ${String(revealed.args.square)}, the game stored ${hunt.clearTreasure}`);
  const published = one("HuntPublished");

  const dugs = of("Dug");
  if (dugs.length !== hunt.digs) fail(id, `${hunt.digs} digs stored but ${dugs.length} Dug events`);
  const digs = Array.from({ length: hunt.digs }, (_, index) => {
    const found = dugs.filter((e) => e.args.digIndex === index);
    if (found.length !== 1) fail(id, `expected one Dug event for dig index ${index}, found ${found.length}`);
    const dug = found[0]!;
    if (String(dug.args.clue).toLowerCase() !== handles.clues[index]!.toLowerCase()) fail(id, `the Dug event for dig index ${index} carries a clue handle other than the stored one`);
    if (dug.block < hunt.startBlock || dug.block > hunt.finishBlock) fail(id, `dig index ${index} was mined in block ${dug.block}, outside the hunt`);
    return { txHash: dug.txHash, block: dug.block };
  });

  return {
    digs,
    txs: { start: started.txHash, finish: finished.txHash, requestReveal: requested.txHash, confirmReveal: revealed.txHash, publish: published.txHash },
  };
}

type Context = { publicClient: PublicClient; sdk: ReturnType<typeof makeSdk>; read: Read; unpaidClue: number };

async function replayOf(c: Context, s: Selected, events: readonly GameEvent[]): Promise<Replay> {
  const { publicClient, sdk, read, unpaidClue } = c;
  const { id, hunt, handles } = s;
  const { digs: digTxs, txs } = huntTxs(s, events);

  const squares = handles.squares.slice(0, hunt.digs);
  const clues = handles.clues.slice(0, hunt.digs);
  // The order the key holders sign is the order the eth_call checks: treasure, squares, clues, paid, winnings.
  const opened = [handles.treasure, ...squares, ...clues, handles.paid, handles.winnings];
  const result = await withRetry(`public decrypt of hunt ${id}`, (timeout) => sdk.decryption.decryptPublicValues(opened, { timeout }));
  const values = opened.map((handle) => clearOf(result.clearValues, handle));
  const decryptionProof = result.decryptionProof.toLowerCase() as Hex;
  if (!/^0x(?:[0-9a-f]{2})+$/.test(decryptionProof)) fail(id, "the relayer's decryption proof is not whole bytes of hex");

  const atBlock = await settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 }));
  const verdict = await verifyOnChain(pinned(publicClient, atBlock), opened, values, decryptionProof);
  if (!verdict.verified) fail(id, `Zama's KMSVerifier did not accept the key holders' signatures at block ${atBlock} (${verdict.detail})`);

  const treasure = values[0]!;
  const squareValues = values.slice(1, 1 + hunt.digs);
  const clueValues = values.slice(1 + hunt.digs, 1 + 2 * hunt.digs);
  const paidValue = values[1 + 2 * hunt.digs]!;
  const winnings = values[2 + 2 * hunt.digs]!;

  if (treasure > 255n || Number(treasure) !== hunt.clearTreasure) fail(id, `the decrypted treasure ${treasure} is not the stored clear treasure ${hunt.clearTreasure}`);
  if (paidValue !== 0n && paidValue !== 1n) fail(id, `the paid flag decrypted to ${paidValue}`);
  const paid = paidValue === 1n;

  let firstHitIndex: number | null = null;
  const digs: Dig[] = [];
  for (let index = 0; index < hunt.digs; index++) {
    const square = squareValues[index]!;
    const clue = clueValues[index]!;
    if (square > 255n) fail(id, `dig index ${index} decrypted to square ${square}, off the grid`);
    // An unpaid hunt's digs all get UNPAID_CLUE, exactly as SoloHunt.dig selects it.
    const rule = paid ? await read<number>("clueOf", [Number(treasure), Number(square)]) : unpaidClue;
    if (clue !== BigInt(rule)) fail(id, `dig index ${index} on square ${squareName(Number(square))} got clue ${clue}, the game's rule gives ${rule}`);
    if (firstHitIndex === null && square === treasure) firstHitIndex = index;
    digs.push({
      index,
      square: Number(square),
      clue: Number(clue),
      squareHandle: asHash(squares[index]!, "square handle"),
      clueHandle: asHash(clues[index]!, "clue handle"),
      txHash: digTxs[index]!.txHash,
      block: asNumber(digTxs[index]!.block, "dig block"),
    });
  }

  const prize = paid && firstHitIndex !== null ? await read<bigint>("prizeForDig", [BigInt(firstHitIndex)]) : 0n;
  if (winnings !== prize) fail(id, `the winnings decrypted to ${winnings}, the game's prize table gives ${prize}`);
  if (digs.length !== hunt.digs) fail(id, `${digs.length} digs exported but huntOf says ${hunt.digs}`);

  return {
    id: asNumber(id, "hunt id"),
    player: getAddress(hunt.player),
    startBlock: asNumber(hunt.startBlock, "start block"),
    finishBlock: asNumber(hunt.finishBlock, "finish block"),
    treasure: Number(treasure),
    treasureHandle: asHash(handles.treasure, "treasure handle"),
    paid,
    paidHandle: asHash(handles.paid, "paid handle"),
    winnings: asNumber(winnings, "winnings"),
    winningsHandle: asHash(handles.winnings, "winnings handle"),
    firstHitIndex,
    digs,
    txs,
    proofHandles: opened.map((handle) => asHash(handle, "proof handle")),
    decryptionProof,
    proof: { verifiedOnChain: true, kmsVerifier: getAddress(KMS_VERIFIER), atBlock: asNumber(atBlock, "proof block") },
  };
}

async function main(): Promise<void> {
  const { game } = loadDeployment();
  const fromBlock = deployBlock();
  const gameAbi = loadAbi("SoloHunt");
  const publicClient = await sepoliaClient();
  const read: Read = <T>(functionName: string, args: readonly unknown[] = [], blockNumber?: bigint) =>
    settled(functionName, () => publicClient.readContract({ address: game, abi: gameAbi, functionName, args, blockNumber }) as Promise<T>);

  const head = await settled("block number", () => publicClient.getBlockNumber({ cacheTime: 0 }));
  const snapshot = head - SNAPSHOT_DEPTH;
  const huntCount = await read<bigint>("huntCount", [], snapshot);
  if (huntCount > MAX_HUNTS) stop(`The game has ${huntCount} hunts, over the ${MAX_HUNTS} this script reads one by one. Nothing was written.`);
  console.log(`Game ${game} on Sepolia, snapshot at block ${snapshot}: ${huntCount} hunts.`);

  // Every state read happens at the snapshot, up front: publicnode keeps old state only about 128 blocks.
  const selected: Selected[] = [];
  for (let id = 1n; id <= huntCount; id++) {
    const hunt = await huntOf(publicClient, game, gameAbi, id, snapshot);
    if (hunt.stage === "Revealed" && hunt.published) selected.push({ id, hunt, handles: await handlesOf(publicClient, game, gameAbi, id, snapshot) });
  }
  if (selected.length === 0) stop("No hunt is both revealed and published, so there is nothing to replay. Nothing was written.");
  console.log(`Revealed and published: hunts ${selected.map((s) => s.id).join(", ")}.`);

  const events = await gameEvents(publicClient, game, gameAbi, fromBlock, snapshot);
  const unpaidClue = await read<number>("UNPAID_CLUE");

  // decryptPublicValues needs no signer, but makeSdk takes a wallet: this one has a throwaway key, no funds,
  // and never signs or sends.
  const throwaway = createWalletClient({ account: privateKeyToAccount(generatePrivateKey()), chain: sepolia, transport: http(rpcUrl) });
  const sdk = makeSdk(publicClient, throwaway);
  const hunts: Replay[] = [];
  try {
    for (const s of selected) hunts.push(await replayOf({ publicClient, sdk, read, unpaidClue }, s, events));
  } finally {
    sdk.terminate();
  }

  const record = {
    chainId: SEPOLIA_CHAIN_ID,
    game: getAddress(game),
    exportedAt: new Date().toISOString(),
    exportedAtBlock: asNumber(snapshot, "snapshot block"),
    hunts,
  };
  const lines = hunts.map((h) => {
    const hit = h.firstHitIndex === null ? "no hit" : `first hit at dig index ${h.firstHitIndex}`;
    return `hunt ${h.id}: treasure ${squareName(h.treasure)}, ${hit}, winnings ${h.winnings} base units (${formatUnits(BigInt(h.winnings), 6)} cUSDT)`;
  });
  writeFileSync(OUTPUT_PATH, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  for (const line of lines) console.log(line);
  console.log(`Wrote deployments/sepolia-replays.json: ${hunts.length} hunts, every value checked on chain.`);
  process.exit(0);
}

main().catch((error: unknown) => {
  console.log(`export-replays stopped: ${describe(error)}. Nothing was written.`);
  process.exit(1);
});
