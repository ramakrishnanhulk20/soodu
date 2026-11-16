// The security wallet's own test hunts. Several claims are tested on the same few hunts, so every step
// (outfit, start, dig, finish, reveal, confirm, publish) is written to security/results/journal.json with
// its transaction hash, and a script that needs a step done either finds it there or does it. The journal
// holds only public data: hunt ids, handles, squares the wallet chose, clues it opened, hashes.
//
// Kinds of hunt, by what the wallet sends as the entry fee:
//   U0  nothing: a zero handle with an empty proof, no dig        (unpaid)
//   U4  4 cUSDT, no dig                                           (unpaid)
//   UW  the wallet's whole balance, no dig                        (unpaid)
//   U6  6 cUSDT, one dig                                          (unpaid)
//   P5  exactly 5 cUSDT, six digs played by the greedy solver     (paid)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import { type Hex, toHex } from "viem";
import { type Chain, cusdtAbi, openChain } from "./chain.js";
import { HIT, SHOVELS, handlesOf, huntOf, narrow, pickSquare } from "./hunt.js";
import { type Sdk, encrypt, makeSdk, openPrivately, openPublicly } from "./zama.js";

export type Kind = "U0" | "U4" | "UW" | "U6" | "P5";

export type TxNote = { tx: Hex; block: string; gasUsed: string; gasLimit: string; calldataBytes: number };

export type DigEntry = TxNote & { index: number; square: number; squareHandle: Hex; clueHandle: Hex; clue: number; replayedInput: boolean };

export type HuntEntry = {
  kind: string;
  huntId: string;
  fee: string;
  start: TxNote & { emptyProof: boolean };
  balanceHandles: { before: Hex; afterStart: Hex; afterFinish?: Hex };
  digs: DigEntry[];
  starved: (TxNote & { reason: string })[];
  finish?: TxNote & { deferred: boolean };
  earlyReveal: (TxNote & { reason: string })[];
  reveal?: TxNote;
  confirm?: TxNote & { treasure: number };
  publish?: TxNote;
};

export type Journal = { game: string; outfit?: TxNote; fundBank?: TxNote; hunts: Record<string, HuntEntry> };

const JOURNAL_PATH = fileURLToPath(new URL("../../results/journal.json", import.meta.url));
const ZERO_HANDLE = toHex(0, { size: 32 });
const CUSDT_UNIT = 1_000_000n;

export type Campaign = {
  chain: Chain;
  sdk: Sdk;
  journal: Journal;
  save(): void;
  close(): void;
};

function loadAll(): Record<string, Journal> {
  if (!existsSync(JOURNAL_PATH)) return {};
  return JSON.parse(readFileSync(JOURNAL_PATH, "utf8")) as Record<string, Journal>;
}

export async function openCampaign(): Promise<Campaign> {
  const chain = await openChain();
  const all = loadAll();
  const key = chain.scope.game.toLowerCase();
  const journal = all[key] ?? { game: chain.scope.game, hunts: {} };
  const sdk = makeSdk(chain.publicClient, chain.walletClient);
  return {
    chain,
    sdk,
    journal,
    save() {
      const latest = loadAll();
      latest[key] = journal;
      mkdirSync(fileURLToPath(new URL("../../results/", import.meta.url)), { recursive: true });
      writeFileSync(JOURNAL_PATH, `${JSON.stringify(latest, null, 2)}\n`, "utf8");
    },
    close() {
      sdk.terminate();
    },
  };
}

function note(mined: { receipt: { transactionHash: Hex; blockNumber: bigint; gasUsed: bigint }; gasLimit: bigint; input: Hex }): TxNote {
  return {
    tx: mined.receipt.transactionHash,
    block: mined.receipt.blockNumber.toString(),
    gasUsed: mined.receipt.gasUsed.toString(),
    gasLimit: mined.gasLimit.toString(),
    calldataBytes: (mined.input.length - 2) / 2,
  };
}

/** The wallet's cUSDT balance handle as of `block` (a zero handle when it never held any). */
export async function balanceHandle(c: Campaign, block?: bigint): Promise<Hex> {
  return c.chain.read<Hex>(c.chain.scope.cusdt, cusdtAbi, "confidentialBalanceOf", [c.chain.wallet.address], block);
}

/** Opens balance handles the wallet owns, in one relayer request. A zero handle is a balance of zero. */
export async function openBalances(c: Campaign, handles: readonly Hex[]): Promise<bigint[]> {
  const real = [...new Set(handles.filter((h) => BigInt(h) !== 0n))];
  const opened = await openPrivately(c.sdk, "open the wallet's own cUSDT balances", real, c.chain.scope.cusdt);
  return handles.map((h) => (BigInt(h) === 0n ? 0n : opened[real.indexOf(h)]!));
}

export async function ensureOutfit(c: Campaign): Promise<TxNote> {
  if (c.journal.outfit) return c.journal.outfit;
  const mined = await c.chain.send("outfit", { address: c.chain.scope.outfitter, abi: c.chain.outfitterAbi, functionName: "outfit" });
  c.journal.outfit = note(mined);
  c.save();
  await c.chain.headAtLeast(mined.receipt.blockNumber + 1n);
  return c.journal.outfit;
}

async function liveHuntId(c: Campaign): Promise<bigint> {
  return c.chain.read<bigint>(c.chain.scope.game, c.chain.gameAbi, "liveHuntOf", [c.chain.wallet.address]);
}

async function feeFor(c: Campaign, kind: Kind): Promise<{ label: string; handle: Hex; proof: Hex }> {
  const { scope, wallet } = c.chain;
  if (kind === "U0") {
    // The cheapest start there is: no encryption and no relayer request, if the live token takes it.
    const bare = await c.chain.call(wallet.address, { address: scope.cusdt, abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [scope.game, ZERO_HANDLE, "0x", "0x"] });
    if (!bare.reverted) return { label: "nothing (zero handle, empty proof, no relayer request)", handle: ZERO_HANDLE, proof: "0x" };
    const zero = await encrypt(c.sdk, [{ type: "euint64", value: 0n }], scope.cusdt, wallet.address);
    return { label: `an encrypted zero (the token refused a bare zero handle: ${bare.detail})`, handle: zero.handles[0]!, proof: zero.proof };
  }
  let amount: bigint;
  if (kind === "U4") amount = 4n * CUSDT_UNIT;
  else if (kind === "U6") amount = 6n * CUSDT_UNIT;
  else if (kind === "P5") amount = 5n * CUSDT_UNIT;
  else {
    const [whole] = await openBalances(c, [await balanceHandle(c)]);
    if (whole === undefined || whole === 5n * CUSDT_UNIT || whole === 0n) throw new Error("the whole-balance start needs a balance that is neither zero nor exactly the fee");
    amount = whole;
  }
  const input = await encrypt(c.sdk, [{ type: "euint64", value: amount }], scope.cusdt, wallet.address);
  const label = kind === "UW" ? `the whole balance, ${Number(amount) / 1e6} cUSDT` : `${Number(amount) / 1e6} cUSDT`;
  return { label, handle: input.handles[0]!, proof: input.proof };
}

/** Starts a hunt of `kind` unless the journal already has it. Refuses when another hunt of the wallet is live. */
export async function ensureStarted(c: Campaign, kind: Kind): Promise<HuntEntry> {
  const known = c.journal.hunts[kind];
  if (known) return known;
  const { chain } = c;
  await ensureOutfit(c);
  const live = await liveHuntId(c);
  if (live !== 0n) throw new Error(`hunt ${live} of the security wallet is still live; finish it before starting ${kind}`);
  const before = await balanceHandle(c);
  const fee = await feeFor(c, kind);
  const mined = await chain.send(`start ${kind}`, {
    address: chain.scope.cusdt,
    abi: cusdtAbi,
    functionName: "confidentialTransferAndCall",
    args: [chain.scope.game, fee.handle, fee.proof, "0x"],
  });
  const started = chain.events(mined.receipt, chain.scope.game, chain.gameAbi, "HuntStarted");
  const huntId = started[0]?.huntId as bigint | undefined;
  if (started.length !== 1 || huntId === undefined) throw new Error(`start ${kind} emitted ${started.length} HuntStarted events`);
  await chain.headAtLeast(mined.receipt.blockNumber + 1n);
  const afterStart = await balanceHandle(c, mined.receipt.blockNumber);
  const entry: HuntEntry = {
    kind,
    huntId: huntId.toString(),
    fee: fee.label,
    start: { ...note(mined), emptyProof: fee.proof === "0x" },
    balanceHandles: { before, afterStart },
    digs: [],
    starved: [],
    earlyReveal: [],
  };
  c.journal.hunts[kind] = entry;
  c.save();
  return entry;
}

/** One dig on the wallet's own hunt: a fresh encryption of `square`, then the clue opened by the wallet. */
export async function dig(c: Campaign, entry: HuntEntry, square: number): Promise<DigEntry> {
  const { chain } = c;
  const huntId = BigInt(entry.huntId);
  const input = await encrypt(c.sdk, [{ type: "euint8", value: BigInt(square) }], chain.scope.game, chain.wallet.address);
  const mined = await chain.send(`dig ${entry.digs.length + 1} of ${entry.kind}`, {
    address: chain.scope.game,
    abi: chain.gameAbi,
    functionName: "dig",
    args: [huntId, input.handles[0]!, input.proof],
  });
  const dug = chain.events(mined.receipt, chain.scope.game, chain.gameAbi, "Dug");
  if (dug.length !== 1) throw new Error(`the dig emitted ${dug.length} Dug events`);
  const clueHandle = dug[0]!.clue as Hex;
  await chain.headAtLeast(mined.receipt.blockNumber + 1n);
  const [clue] = await openPrivately(c.sdk, `open clue ${entry.digs.length + 1}`, [clueHandle], chain.scope.game);
  const done: DigEntry = {
    ...note(mined),
    index: Number(dug[0]!.digIndex),
    square,
    squareHandle: input.handles[0]!,
    clueHandle,
    clue: Number(clue),
    replayedInput: false,
  };
  entry.digs.push(done);
  c.save();
  return done;
}

/** Digs until `entry` has `count` digs. The paid hunt plays the solver and re-digs a hit; others dig at random. */
export async function ensureDigs(c: Campaign, entry: HuntEntry, count: number): Promise<void> {
  while (entry.digs.length < Math.min(count, SHOVELS)) {
    let square: number;
    if (entry.kind === "P5") {
      const hit = entry.digs.find((d) => d.clue === HIT);
      if (hit) square = hit.square;
      else {
        let candidates = Array.from({ length: 256 }, (_, s) => s);
        for (const d of entry.digs) candidates = narrow(candidates, d.square, d.clue);
        square = candidates.length > 0 ? pickSquare(candidates) : entry.digs[entry.digs.length - 1]!.square;
      }
    } else {
      square = randomInt(0, 256);
    }
    await dig(c, entry, square);
  }
}

/** Finishes the hunt unless the journal says it is finished. Records the balance handle after the payout. */
export async function ensureFinished(c: Campaign, entry: HuntEntry): Promise<HuntEntry> {
  if (entry.finish) return entry;
  const { chain } = c;
  const mined = await chain.send(`finish ${entry.kind}`, { address: chain.scope.game, abi: chain.gameAbi, functionName: "finish", args: [BigInt(entry.huntId)] });
  const finished = chain.events(mined.receipt, chain.scope.game, chain.gameAbi, "HuntFinished");
  if (finished.length !== 1) throw new Error(`finish emitted ${finished.length} HuntFinished events`);
  entry.finish = { ...note(mined), deferred: finished[0]!.payoutDeferred === true };
  await chain.headAtLeast(mined.receipt.blockNumber + 1n);
  entry.balanceHandles.afterFinish = await balanceHandle(c, mined.receipt.blockNumber);
  c.save();
  return entry;
}

/** A finish sent with too little gas, expected to be mined as a revert. The hunt must stay live. */
export async function starvedFinish(c: Campaign, entry: HuntEntry, gas: bigint): Promise<TxNote & { reason: string; status: string }> {
  const { chain } = c;
  const mined = await chain.send(`finish ${entry.kind} with only ${gas} gas`, { address: chain.scope.game, abi: chain.gameAbi, functionName: "finish", args: [BigInt(entry.huntId)], gas }, { expectRevert: true });
  const result = { ...note(mined), reason: mined.reason ?? "it did not revert", status: mined.receipt.status };
  if (mined.receipt.status === "reverted") {
    entry.starved.push(result);
  } else {
    const finished = chain.events(mined.receipt, chain.scope.game, chain.gameAbi, "HuntFinished");
    entry.finish = { ...note(mined), deferred: finished[0]?.payoutDeferred === true };
    await chain.headAtLeast(mined.receipt.blockNumber + 1n);
    entry.balanceHandles.afterFinish = await balanceHandle(c, mined.receipt.blockNumber);
  }
  c.save();
  return result;
}

/** Brings the kind's hunt to at least: started, with `digs` digs, and finished when asked. */
export async function ensureHunt(c: Campaign, kind: Kind, want: { digs?: number; finished?: boolean } = {}): Promise<HuntEntry> {
  const entry = await ensureStarted(c, kind);
  if (!entry.finish && want.digs !== undefined) await ensureDigs(c, entry, want.digs);
  if (want.finished) await ensureFinished(c, entry);
  return entry;
}

/**
 * A live hunt of the wallet with between 1 and 5 digs, for scripts that attack a live hunt. It is the
 * paid hunt while that is at the right point; otherwise a spare paid hunt is started (and journaled under
 * its own name), so a script still runs on its own after the paid hunt has moved on.
 */
export async function liveHuntWithDigs(c: Campaign): Promise<HuntEntry> {
  const p5 = c.journal.hunts.P5;
  if (!p5 || (!p5.finish && p5.digs.length < SHOVELS)) {
    const entry = await ensureHunt(c, "P5", { digs: 1 });
    if (!entry.finish && entry.digs.length < SHOVELS) return entry;
  }
  const spare = Object.values(c.journal.hunts).find((h) => h.kind.startsWith("S") && !h.finish && h.digs.length >= 1 && h.digs.length < SHOVELS);
  if (spare) return spare;
  const live = await liveHuntId(c);
  if (live !== 0n) {
    const blocking = Object.values(c.journal.hunts).find((h) => h.huntId === live.toString());
    if (!blocking) throw new Error(`hunt ${live} of the security wallet is live and not in the journal; finish it by hand first`);
    await ensureFinished(c, blocking);
  }
  const name = `S${Object.keys(c.journal.hunts).filter((k) => k.startsWith("S")).length + 1}`;
  await ensureOutfit(c);
  const before = await balanceHandle(c);
  const input = await encrypt(c.sdk, [{ type: "euint64", value: 5n * CUSDT_UNIT }], c.chain.scope.cusdt, c.chain.wallet.address);
  const mined = await c.chain.send(`start ${name}`, {
    address: c.chain.scope.cusdt,
    abi: cusdtAbi,
    functionName: "confidentialTransferAndCall",
    args: [c.chain.scope.game, input.handles[0]!, input.proof, "0x"],
  });
  const started = c.chain.events(mined.receipt, c.chain.scope.game, c.chain.gameAbi, "HuntStarted");
  const huntId = started[0]?.huntId as bigint | undefined;
  if (huntId === undefined) throw new Error("the spare start emitted no HuntStarted");
  await c.chain.headAtLeast(mined.receipt.blockNumber + 1n);
  const entry: HuntEntry = {
    kind: name,
    huntId: huntId.toString(),
    fee: "5 cUSDT",
    start: { ...note(mined), emptyProof: false },
    balanceHandles: { before, afterStart: await balanceHandle(c, mined.receipt.blockNumber) },
    digs: [],
    starved: [],
    earlyReveal: [],
  };
  c.journal.hunts[name] = entry;
  c.save();
  await dig(c, entry, randomInt(0, 256));
  return entry;
}

/** Sends requestReveal expecting a mined revert (too early). Returns what happened. */
export async function earlyReveal(c: Campaign, entry: HuntEntry): Promise<TxNote & { reason: string; status: string }> {
  const { chain } = c;
  const mined = await chain.send(`requestReveal ${entry.kind} before the delay has passed`, { address: chain.scope.game, abi: chain.gameAbi, functionName: "requestReveal", args: [BigInt(entry.huntId)], gas: 200_000n }, { expectRevert: true });
  const result = { ...note(mined), reason: mined.reason ?? "it did not revert", status: mined.receipt.status };
  if (mined.receipt.status === "reverted") entry.earlyReveal.push(result);
  else entry.reveal = note(mined);
  c.save();
  return result;
}

/** Waits for finish plus the reveal delay, then requests the reveal unless someone already did. */
export async function ensureRevealRequested(c: Campaign, entry: HuntEntry): Promise<HuntEntry> {
  const { chain } = c;
  if (!entry.finish) throw new Error(`${entry.kind} is not finished`);
  const state = await huntOf(chain, BigInt(entry.huntId));
  if (state.stage !== "Finished") return entry;
  const delay = await chain.read<bigint>(chain.scope.game, chain.gameAbi, "revealDelay");
  const due = state.finishBlock + delay;
  const head = await chain.head();
  if (head < due - 1n) {
    console.log(`  waiting for block ${due - 1n} so the reveal of ${entry.kind} can be mined at ${due} or later (head ${head}, about ${Math.ceil(Number(due - head) / 5)} minutes)`);
    await waitForBlock(chain, due - 1n);
  }
  const mined = await chain.send(`requestReveal ${entry.kind}`, { address: chain.scope.game, abi: chain.gameAbi, functionName: "requestReveal", args: [BigInt(entry.huntId)], gas: 400_000n }, { expectRevert: true });
  if (mined.receipt.status === "reverted") {
    entry.earlyReveal.push({ ...note(mined), reason: mined.reason ?? "unknown" });
    c.save();
    await waitForBlock(chain, due);
    const again = await chain.send(`requestReveal ${entry.kind}`, { address: chain.scope.game, abi: chain.gameAbi, functionName: "requestReveal", args: [BigInt(entry.huntId)] });
    entry.reveal = note(again);
  } else {
    entry.reveal = note(mined);
  }
  c.save();
  await chain.headAtLeast(BigInt(entry.reveal.block) + 1n);
  return entry;
}

export async function waitForBlock(chain: Chain, block: bigint): Promise<void> {
  let last = Date.now();
  for (;;) {
    const head = await chain.head();
    if (head >= block) return;
    if (Date.now() - last > 120_000) {
      console.log(`  block ${head} of ${block}`);
      last = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 6_000));
  }
}

/** Reads the public treasure with the key holders' proof and records it on chain, unless already done. */
export async function ensureConfirmed(c: Campaign, entry: HuntEntry): Promise<{ treasure: number; proof?: Hex }> {
  const { chain } = c;
  const huntId = BigInt(entry.huntId);
  await ensureRevealRequested(c, entry);
  const state = await huntOf(chain, huntId);
  if (state.stage === "Revealed") return { treasure: state.clearTreasure };
  const handles = await handlesOf(chain, huntId);
  const opened = await openPublicly(c.sdk, `public decrypt of ${entry.kind}'s treasure`, [handles.treasure]);
  const treasure = Number(opened.values[0]);
  const mined = await chain.send(`confirmReveal ${entry.kind}`, { address: chain.scope.game, abi: chain.gameAbi, functionName: "confirmReveal", args: [huntId, treasure, opened.proof] });
  entry.confirm = { ...note(mined), treasure };
  c.save();
  await chain.headAtLeast(mined.receipt.blockNumber + 1n);
  return { treasure, proof: opened.proof };
}

export async function ensurePublished(c: Campaign, entry: HuntEntry): Promise<HuntEntry> {
  const { chain } = c;
  const huntId = BigInt(entry.huntId);
  await ensureRevealRequested(c, entry);
  const state = await huntOf(chain, huntId);
  if (state.published) return entry;
  const mined = await chain.send(`publish ${entry.kind}`, { address: chain.scope.game, abi: chain.gameAbi, functionName: "publish", args: [huntId] });
  entry.publish = note(mined);
  c.save();
  await chain.headAtLeast(mined.receipt.blockNumber + 1n);
  return entry;
}
