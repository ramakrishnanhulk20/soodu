import type { ZamaSDK } from "@zama-fhe/sdk";
import { type Address, type Hex, type PublicClient, BaseError, ContractFunctionRevertedError, encodeAbiParameters, isAddressEqual, isHex } from "viem";
// Straight from the ABI files rather than contracts.ts, whose "@/" imports node's test runner cannot resolve.
import { abi as kmsVerifierAbi, address as KMS_VERIFIER } from "../../data/abi/KMSVerifier.ts";
import { abi as soloHuntAbi, address as SOLO_HUNT_ADDRESS, deployBlock as GAME_DEPLOY_BLOCK } from "../../data/abi/SoloHunt.ts";

/** 1 live, 2 finished, 3 reveal requested, 4 revealed. */
export type Stage = 1 | 2 | 3 | 4;

export type HuntChain = {
  huntId: bigint;
  player: Address;
  stage: Stage;
  digs: number;
  finishBlock: bigint;
  published: boolean;
  /** Set only at stage 4, where only a passing FHE.checkSignatures can have stored it. */
  clearTreasure: number | null;
  /** squares and clues cut to `digs`. */
  handles: { treasure: Hex; paid: Hex; winnings: Hex; squares: Hex[]; clues: Hex[] };
  /** The one block every read used. */
  readAt: bigint;
  /** finishBlock + revealDelay, null while live. */
  revealAt: bigint | null;
  dugTxs: { digIndex: number; hash: Hex; block: bigint }[];
};

export type Checked<T> = { value: T; verified: boolean };

/**
 * Where a check has got to, reported as each part actually finishes so a screen never ticks ahead of the work:
 * the chain read, the public decryption, the KMSVerifier answer, then the contract's own clue and prize rules.
 */
export type CheckStep = "read" | "opened" | "signed" | "rules";

export type HuntCheck = {
  chain: HuntChain;
  /** Null at stage 1 and 2. */
  treasure: Checked<number> | null;
  /** Empty unless published. */
  digs: { index: number; square: Checked<number>; clue: Checked<number>; clueByRule: number; fair: boolean; tx: Hex | null }[];
  paid: Checked<boolean> | null;
  winnings: Checked<bigint> | null;
  /** prizeForDig(first dig on the treasure), or 0 for no hit or unpaid. */
  winningsByRule: bigint | null;
  /** Null when not enough is public to say. */
  fair: boolean | null;
};

const SOLO_HUNT = { address: SOLO_HUNT_ADDRESS, abi: soloHuntAbi } as const;
const DUG = soloHuntAbi.find((item) => item.type === "event" && item.name === "Dug")!;
const LOG_WINDOW_BLOCKS = 5_000n;
const READ_TRIES = 3;
const POLL_MS = 2_000;
const OPEN_RETRY_EVERY_MS = 2_000;
const OPEN_RETRY_FOR_MS = 120_000;
/** A uint256 has at most 78 decimal digits; anything longer is refused before it is parsed. */
const MAX_ID_DIGITS = 78;
const MAX_UINT64 = 2n ** 64n - 1n;

/** The hunt id is outside 1 to huntCount, so the game holds no such hunt. */
export class UnknownHuntError extends Error {
  constructor() {
    super("There is no hunt with that number.");
    this.name = "UnknownHuntError";
  }
}

/** The relayer kept failing for the whole bounded retry, or answered with values of the wrong shape. */
export class PublicDecryptError extends Error {
  constructor(reason: string, options: { cause?: unknown } = {}) {
    super(reason, options);
    this.name = "PublicDecryptError";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDecodedRevert(error: unknown): boolean {
  if (!(error instanceof BaseError)) return false;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return reverted instanceof ContractFunctionRevertedError && reverted.data !== undefined;
}

/**
 * A hunt id from a URL: only a whole decimal number from 1 to `huntCount`, written with ASCII digits and no
 * sign, exponent, spaces or leading zeros. Anything else, null included, is null.
 */
export function parseHuntId(input: string | null, huntCount: bigint): bigint | null {
  if (input === null || input.length > MAX_ID_DIGITS || !/^[1-9][0-9]*$/.test(input)) return null;
  const huntId = BigInt(input);
  return huntId <= huntCount ? huntId : null;
}

/** One uint256 word per value, booleans as 1 or 0: the cleartext layout Zama's key holders sign. */
export function encodeWords(values: readonly (bigint | number | boolean)[]): Hex {
  const words = values.map((value) => (typeof value === "boolean" ? (value ? 1n : 0n) : BigInt(value)));
  return encodeAbiParameters(
    words.map(() => ({ type: "uint256" }) as const),
    words,
  );
}

/**
 * Asks Zama's KMSVerifier by eth_call whether the key holders signed exactly these handles and words with this
 * proof, the check FHE.checkSignatures makes on chain. Only a true return is a yes: a false return, a revert
 * or an RPC that never answers is a no, and none of them throws.
 */
export async function kmsAccepts(client: PublicClient, handles: readonly Hex[], words: Hex, proof: Hex): Promise<boolean> {
  if (handles.length === 0 || !isHex(proof, { strict: true }) || proof.length <= 2 || !isHex(words, { strict: true })) return false;
  for (let attempt = 1; ; attempt++) {
    try {
      const { result } = await client.simulateContract({
        address: KMS_VERIFIER,
        abi: kmsVerifierAbi,
        functionName: "verifyDecryptionEIP712KMSSignatures",
        args: [[...handles], words, proof],
      });
      return result === true;
    } catch (error) {
      if (attempt === READ_TRIES || isDecodedRevert(error) || !(error instanceof BaseError)) return false;
      await sleep(POLL_MS);
    }
  }
}

/** The SDK returns small types as numbers, larger ones as bigints and ebool as a boolean. */
function clearOf(values: Record<string, unknown>, handle: Hex): bigint {
  const key = Object.keys(values).find((k) => k.toLowerCase() === handle.toLowerCase());
  const value = key === undefined ? undefined : values[key];
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "boolean") return value ? 1n : 0n;
  throw new PublicDecryptError("the relayer returned no usable value for a handle");
}

/**
 * Opens `handles` publicly, with the bounded retry used for a fresh clue (ARCHITECTURE d5): every 2 s for up to
 * 120 s on anything but a decoded contract revert. Returns the values in the order of `handles` and the proof.
 */
export async function publicDecrypt(sdk: ZamaSDK, handles: readonly Hex[]): Promise<{ values: bigint[]; proof: Hex }> {
  const startedAt = Date.now();
  for (;;) {
    const left = OPEN_RETRY_FOR_MS - (Date.now() - startedAt);
    try {
      const opened = await sdk.decryption.decryptPublicValues([...handles], { timeout: Math.max(left, OPEN_RETRY_EVERY_MS) });
      if (!isHex(opened.decryptionProof, { strict: true })) throw new PublicDecryptError("the relayer's proof is not hex");
      return { values: handles.map((handle) => clearOf(opened.clearValues, handle)), proof: opened.decryptionProof };
    } catch (error) {
      if (error instanceof PublicDecryptError) throw error;
      if (isDecodedRevert(error)) throw new PublicDecryptError("a contract refused the public decryption", { cause: error });
      if (Date.now() - startedAt + OPEN_RETRY_EVERY_MS > OPEN_RETRY_FOR_MS) throw new PublicDecryptError("the relayer did not open the values", { cause: error });
      await sleep(OPEN_RETRY_EVERY_MS);
    }
  }
}

/** A value the relayer returned for a square, clue or treasure must be one byte; anything else is refused. */
function byte(value: bigint): number {
  if (value < 0n || value > 255n) throw new PublicDecryptError("the relayer returned a value off the grid");
  return Number(value);
}

/**
 * The hunt's Dug logs from the game's own address only, filtered by hunt, between the hunt's start block and
 * `toBlock` in windows of at most 5,000 blocks, so a check never scans the game's whole history. A dig counts only when exactly one log carries the clue handle storage holds
 * for it: any contract can emit an event with the same signature, and a reorganised dig leaves a stale log.
 */
async function dugTxsOf(client: PublicClient, huntId: bigint, clues: readonly Hex[], fromBlock: bigint, toBlock: bigint): Promise<HuntChain["dugTxs"]> {
  const found = new Map<number, { hash: Hex; block: bigint }[]>();
  for (let from = fromBlock; from <= toBlock; from += LOG_WINDOW_BLOCKS) {
    const last = from + LOG_WINDOW_BLOCKS - 1n;
    const logs = await client.getLogs({ address: SOLO_HUNT.address, event: DUG, args: { huntId }, fromBlock: from, toBlock: last < toBlock ? last : toBlock, strict: true });
    for (const log of logs) {
      if (!isAddressEqual(log.address, SOLO_HUNT.address) || log.transactionHash === null || log.blockNumber === null) continue;
      const { huntId: loggedHunt, digIndex, clue } = log.args;
      if (loggedHunt !== huntId || typeof digIndex !== "number" || digIndex >= clues.length) continue;
      if (typeof clue !== "string" || clue.toLowerCase() !== clues[digIndex]!.toLowerCase()) continue;
      found.set(digIndex, [...(found.get(digIndex) ?? []), { hash: log.transactionHash, block: log.blockNumber }]);
    }
  }
  return [...found]
    .filter(([, txs]) => txs.length === 1)
    .map(([digIndex, [tx]]) => ({ digIndex, hash: tx!.hash, block: tx!.block }))
    .sort((a, b) => a.digIndex - b.digIndex);
}

async function readHuntOnce(client: PublicClient, huntId: bigint): Promise<HuntChain> {
  const readAt = await client.getBlockNumber({ cacheTime: 0 });
  const [huntCount, revealDelay] = await Promise.all([
    client.readContract({ ...SOLO_HUNT, functionName: "huntCount", blockNumber: readAt }),
    client.readContract({ ...SOLO_HUNT, functionName: "revealDelay", blockNumber: readAt }),
  ]);
  if (huntId < 1n || huntId > huntCount) throw new UnknownHuntError();
  const [[player, stage, digs, startBlock, finishBlock, , published, clearTreasure], [treasure, paid, winnings, squares, clues]] = await Promise.all([
    client.readContract({ ...SOLO_HUNT, functionName: "huntOf", args: [huntId], blockNumber: readAt }),
    client.readContract({ ...SOLO_HUNT, functionName: "handlesOf", args: [huntId], blockNumber: readAt }),
  ]);
  if (stage < 1 || stage > 4 || digs > squares.length) throw new UnknownHuntError();
  const handles = { treasure, paid, winnings, squares: squares.slice(0, digs), clues: clues.slice(0, digs) };
  return {
    huntId,
    player,
    stage: stage as Stage,
    digs,
    finishBlock,
    published,
    clearTreasure: stage === 4 ? clearTreasure : null,
    handles,
    readAt,
    revealAt: stage === 1 ? null : finishBlock + revealDelay,
    // Every dig lands between the start and the finish; a live hunt has no finish yet.
    dugTxs: await dugTxsOf(client, huntId, handles.clues, startBlock, stage === 1 ? readAt : finishBlock),
  };
}

/**
 * Reads one hunt as the chain holds it: huntOf, handlesOf, huntCount and revealDelay at one block, and its Dug
 * transactions. Throws UnknownHuntError for an id outside 1 to huntCount. A read a lagging node refuses is
 * tried again at a fresh block, three times in all.
 */
export async function readHunt(client: PublicClient, huntId: bigint): Promise<HuntChain> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readHuntOnce(client, huntId);
    } catch (error) {
      if (error instanceof UnknownHuntError || isDecodedRevert(error) || attempt === READ_TRIES) throw error;
      await sleep(POLL_MS);
    }
  }
}

/**
 * Everything anyone can check about a hunt, from the chain and Zama's public decryption, for a visitor who
 * never signs in. Stage 1 or 2: nothing is public. Stage 3: the treasure is opened publicly and checked with
 * KMSVerifier. Stage 4: the treasure is the stored clearTreasure. Published: one public decryption of the
 * treasure, squares, clues, paid flag and winnings, one KMSVerifier check of exactly those values as this page
 * encodes them, then every clue against SoloHunt.clueOf and the winnings against SoloHunt.prizeForDig, read on
 * chain so the page keeps no copy of the rules. A false or failed KMS answer never throws: it leaves every value
 * unverified and the hunt unfair. Throws UnknownHuntError, and PublicDecryptError when the relayer never opens
 * the values or returns values of the wrong shape.
 */
export async function checkHunt(client: PublicClient, sdk: ZamaSDK, huntId: bigint, onStep?: (step: CheckStep) => void): Promise<HuntCheck> {
  const chain = await readHunt(client, huntId);
  onStep?.("read");
  const nothingYet: HuntCheck = { chain, treasure: null, digs: [], paid: null, winnings: null, winningsByRule: null, fair: null };
  if (chain.stage === 1 || chain.stage === 2) return nothingYet;

  if (!chain.published) {
    if (chain.clearTreasure !== null) return { ...nothingYet, treasure: { value: chain.clearTreasure, verified: true } };
    const opened = await publicDecrypt(sdk, [chain.handles.treasure]);
    onStep?.("opened");
    const value = byte(opened.values[0]!);
    const verified = await kmsAccepts(client, [chain.handles.treasure], encodeWords([value]), opened.proof);
    onStep?.("signed");
    return { ...nothingYet, treasure: { value, verified } };
  }

  const { treasure: treasureHandle, squares: squareHandles, clues: clueHandles, paid: paidHandle, winnings: winningsHandle } = chain.handles;
  const list = [treasureHandle, ...squareHandles, ...clueHandles, paidHandle, winningsHandle];
  const opened = await publicDecrypt(sdk, list);
  onStep?.("opened");
  const treasure = byte(opened.values[0]!);
  const squares = opened.values.slice(1, 1 + chain.digs).map(byte);
  const clues = opened.values.slice(1 + chain.digs, 1 + 2 * chain.digs).map(byte);
  const paidWord = opened.values[1 + 2 * chain.digs]!;
  const winnings = opened.values[2 + 2 * chain.digs]!;
  if (paidWord !== 0n && paidWord !== 1n) throw new PublicDecryptError("the relayer returned a paid flag that is not 0 or 1");
  if (winnings < 0n || winnings > MAX_UINT64) throw new PublicDecryptError("the relayer returned winnings outside a uint64");
  const paid = paidWord === 1n;

  // The words are encoded here from the values this page goes on to show, never copied from the relayer, so a
  // true answer covers exactly them. At stage 4 the opened treasure must also be the one storage holds.
  const signed = await kmsAccepts(client, list, encodeWords([treasure, ...squares, ...clues, paid, winnings]), opened.proof);
  const verified = signed && (chain.clearTreasure === null || chain.clearTreasure === treasure);
  onStep?.("signed");

  const read = { address: SOLO_HUNT.address, abi: SOLO_HUNT.abi, blockNumber: chain.readAt } as const;
  const unpaidClue = paid ? null : await client.readContract({ ...read, functionName: "UNPAID_CLUE" });
  const byRule = await Promise.all(squares.map((square) => (unpaidClue !== null ? unpaidClue : client.readContract({ ...read, functionName: "clueOf", args: [treasure, square] }))));
  const firstHit = squares.indexOf(treasure);
  const winningsByRule = paid && firstHit >= 0 ? await client.readContract({ ...read, functionName: "prizeForDig", args: [BigInt(firstHit)] }) : 0n;
  onStep?.("rules");

  const digs = squares.map((square, index) => ({
    index,
    square: { value: square, verified },
    clue: { value: clues[index]!, verified },
    clueByRule: byRule[index]!,
    fair: byRule[index] === clues[index],
    tx: chain.dugTxs.find((dug) => dug.digIndex === index)?.hash ?? null,
  }));
  return {
    chain,
    treasure: { value: chain.clearTreasure ?? treasure, verified },
    digs,
    paid: { value: paid, verified },
    winnings: { value: winnings, verified },
    winningsByRule,
    fair: verified && digs.every((dig) => dig.fair) && winnings === winningsByRule,
  };
}
