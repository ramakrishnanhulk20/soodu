// Seeds the live Sepolia game with real hunts at every stage, so a judge finds it populated: revealed and
// published hunts anyone can check against the contract's own rules, finished hunts waiting for their
// reveal, a live hunt mid-dig, and an unpaid hunt whose wrong fee was refunded. Every hunt is real chain
// data played by team seed wallets, and those wallets must never be counted as outside players.
//
// Run: npm run seed -- --key-file <path> [--revealed N] [--awaiting N] [--live N] [--unpaid N] [--finish-reveals]
// The key file is JSON { "players": ["0x<key>", ...] }; each player needs a little Sepolia ETH.
// Defaults: 3 revealed, 2 awaiting, 1 live, 1 unpaid. Each mined step is written into
// deployments/sepolia-seed.json at once, so a crash never repeats a send. A rerun adds new hunts and
// sends nothing for recorded ones, except that --finish-reveals reveals and publishes every recorded
// awaiting hunt whose reveal block has passed, and any revealed one a crash left short of that.
// Exit code 0 only when every send and every check passed.
import { randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Abi, type Address, type Hex, type PublicClient, type TransactionReceipt, formatEther, formatUnits, getAddress, isAddress, isAddressEqual } from "viem";
import {
  type Sender,
  cusdtAbi,
  describe,
  eventArgs,
  loadAbi,
  loadDeployment,
  parseArgs,
  seconds,
  sender,
  sepoliaClient,
  settled,
  sleep,
  stop,
  txLink,
} from "./lib/chain.js";
import { HIT, type HuntState, SHOVELS, STAGE, handlesOf, huntOf, narrow, pickSquare, squareName } from "./lib/hunt.js";
import { Report } from "./lib/report.js";
import { clearOf, makeSdk, openPrivately, verifyOnChain, withRetry } from "./lib/zama.js";

const KINDS = ["revealed", "awaiting", "live", "unpaid"] as const;
type Kind = (typeof KINDS)[number];
type Stage = (typeof STAGE)[number];
const DEFAULTS: Record<Kind, number> = { revealed: 3, awaiting: 2, live: 1, unpaid: 1 };
const OPTIONS = new Set(["--key-file", "--finish-reveals", ...KINDS.map((kind) => `--${kind}`)]);

/** Caps that keep one run bounded: hunts of each kind, keys in the file, and entries in the record. */
const MAX_PER_KIND = 10;
const MAX_PLAYERS = 16;
const MAX_RECORDED = 1_000;
/** The unpaid hunt sends 4 cUSDT instead of the 5 cUSDT fee, so the game marks it unpaid and cUSDT refunds it. */
const UNPAID_SEND = 4_000_000n;
const LIVE_DIGS = 2;
const UNPAID_DIGS = 2;
/** Gas limits one hunt's sends may add up to, with room to spare, to check a player can pay before anything is sent. */
const GAS_PER_HUNT = 25_000_000n;
const GAS_PER_REVEAL = 3_000_000n;
const SECONDS_PER_BLOCK = 12;
const PROGRESS_EVERY_MS = 60_000;
/** How long a wait may take per block still to come before it gives up, well above Sepolia's 12 s. */
const WAIT_MS_PER_BLOCK = 30_000;
const RECEIPT_TIMEOUT_MS = 300_000;
const RETRY_SEND_AFTER_MS = 5_000;

const RECORD_PATH = fileURLToPath(new URL("../deployments/sepolia-seed.json", import.meta.url));

type HuntRecord = {
  id: number;
  player: Address;
  kind: Kind;
  stage: Stage;
  startBlock: number;
  finishBlock: number;
  txs: Record<string, Hex>;
};
type SeedRecord = { players: Address[]; hunts: HuntRecord[] };

type Sdk = ReturnType<typeof makeSdk>;
type Seat = { sender: Sender; address: Address; label: string; sdk?: Sdk; liveHunt: bigint; ethBefore: bigint; hunts: Kind[] };

type Ctx = {
  publicClient: PublicClient;
  game: Address;
  outfitter: Address;
  token: Address;
  gameAbi: Abi;
  outfitterAbi: Abi;
  entryFee: bigint;
  outfitAmount: bigint;
  unpaidClue: number;
  revealDelay: bigint;
  digWindow: bigint;
  record: SeedRecord;
  /** Hunts this run sent something for: only these must end exactly as seeded. */
  touched: Set<number>;
  /** The clues each player opened at the dig in this run, so the fairness check compares them too. */
  opened: Map<number, number[]>;
};

const report = new Report();
const spent = new Map<string, { gas: bigint[]; wei: bigint[] }>();
let midHunt: HuntRecord | undefined;
let unrevealed: HuntRecord[] = [];

function badRecord(why: string): never {
  stop(`deployments/sepolia-seed.json ${why}. Fix or move it; nothing was sent.`);
}

function whole(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTxHash(value: unknown): value is Hex {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

function checkHunt(value: unknown, index: number): HuntRecord {
  const where = `hunt entry ${index + 1}`;
  if (typeof value !== "object" || value === null) badRecord(`${where} is not an object`);
  const h = value as Partial<Record<keyof HuntRecord, unknown>>;
  if (!whole(h.id) || h.id === 0) badRecord(`${where} has no valid id`);
  if (typeof h.player !== "string" || !isAddress(h.player)) badRecord(`${where} has no valid player`);
  if (!KINDS.includes(h.kind as Kind)) badRecord(`${where} has an unknown kind`);
  if (!STAGE.includes(h.stage as Stage)) badRecord(`${where} has an unknown stage`);
  if (!whole(h.startBlock) || !whole(h.finishBlock)) badRecord(`${where} has no valid blocks`);
  if (typeof h.txs !== "object" || h.txs === null || Array.isArray(h.txs) || !Object.values(h.txs).every(isTxHash)) {
    badRecord(`${where} has no valid txs`);
  }
  return {
    id: h.id,
    player: getAddress(h.player),
    kind: h.kind as Kind,
    stage: h.stage as Stage,
    startBlock: h.startBlock,
    finishBlock: h.finishBlock,
    txs: { ...(h.txs as Record<string, Hex>) },
  };
}

/** The record is read fail closed: anything malformed stops the run rather than being overwritten. */
function loadRecord(): SeedRecord {
  if (!existsSync(RECORD_PATH)) return { players: [], hunts: [] };
  let raw: { players?: unknown; hunts?: unknown };
  try {
    raw = JSON.parse(readFileSync(RECORD_PATH, "utf8")) as { players?: unknown; hunts?: unknown };
  } catch {
    badRecord("is not JSON");
  }
  if (!Array.isArray(raw.players) || !raw.players.every((p) => typeof p === "string" && isAddress(p))) badRecord("has no valid players list");
  if (!Array.isArray(raw.hunts) || raw.hunts.length > MAX_RECORDED) badRecord(`has no hunts list of at most ${MAX_RECORDED} entries`);
  const hunts = raw.hunts.map((hunt, index) => checkHunt(hunt, index));
  if (new Set(hunts.map((hunt) => hunt.id)).size !== hunts.length) badRecord("lists a hunt twice");
  return { players: (raw.players as string[]).map((p) => getAddress(p)), hunts };
}

function saveRecord(record: SeedRecord): void {
  writeFileSync(RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`, "utf8");
}

function loadKeys(path: string): Hex[] {
  if (!existsSync(path)) stop(`No key file at ${path}. Nothing was sent.`);
  let parsed: { players?: unknown };
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as { players?: unknown };
  } catch {
    stop(`${path} is not JSON of the shape { "players": ["0x<key>", ...] }. Nothing was sent.`);
  }
  const list = parsed.players;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PLAYERS) {
    stop(`${path} needs a "players" list of 1 to ${MAX_PLAYERS} keys. Nothing was sent.`);
  }
  const keys = list.map((key, index) => {
    if (typeof key !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(key.trim())) {
      stop(`Player ${index + 1} in ${path} is not a 0x-prefixed 32-byte hex private key. Nothing was sent.`);
    }
    return key.trim() as Hex;
  });
  if (new Set(keys.map((key) => key.toLowerCase())).size !== keys.length) stop(`${path} lists the same key twice. Nothing was sent.`);
  return keys;
}

function countOf(options: Map<string, string | true>, kind: Kind): number {
  const raw = options.get(`--${kind}`);
  if (raw === undefined) return DEFAULTS[kind];
  if (raw === true || !/^[0-9]{1,2}$/.test(raw) || Number(raw) > MAX_PER_KIND) {
    stop(`--${kind} takes a whole number from 0 to ${MAX_PER_KIND}. Nothing was sent.`);
  }
  return Number(raw);
}

function tallyLine(): string {
  return `${report.passed} checks passed, ${report.surprises} surprises`;
}

function cusdt(units: bigint): string {
  return formatUnits(units, 6);
}

function short(address: Address): string {
  return `${address.slice(0, 6)}..${address.slice(-4)}`;
}

function safeNumber(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error(`${value} does not fit a JSON number`);
  return number;
}

function minutesFor(blocks: bigint): number {
  return Math.max(1, Math.ceil((Number(blocks) * SECONDS_PER_BLOCK) / 60));
}

function read<T>(c: Ctx, address: Address, abi: Abi, functionName: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> {
  return settled(functionName, () => c.publicClient.readContract({ address, abi, functionName, args, blockNumber }) as Promise<T>);
}

function head(c: Ctx): Promise<bigint> {
  return settled("block number", () => c.publicClient.getBlockNumber({ cacheTime: 0 }));
}

function sdkOf(c: Ctx, seat: Seat): Sdk {
  seat.sdk ??= makeSdk(c.publicClient, seat.sender.walletClient);
  return seat.sdk;
}

function tally(action: string, receipt: TransactionReceipt): void {
  const entry = spent.get(action) ?? { gas: [], wei: [] };
  entry.gas.push(receipt.gasUsed);
  entry.wei.push(receipt.gasUsed * receipt.effectiveGasPrice);
  spent.set(action, entry);
}

/**
 * Sends one step and waits for it to be mined. A send that never reached the network is retried once.
 * One that did is never sent again, because that could play the step twice; its receipt is awaited
 * once more instead.
 */
async function send(
  c: Ctx,
  seat: Seat,
  action: string,
  step: string,
  write: (nonce: number) => Promise<Hex>,
): Promise<{ receipt: TransactionReceipt; seconds: string }> {
  for (let attempt = 1; ; attempt++) {
    const sent: { hash?: Hex } = {};
    const startedAt = Date.now();
    try {
      const mined = await seat.sender.mined(step, async (nonce) => (sent.hash = await write(nonce)));
      tally(action, mined.receipt);
      return { receipt: mined.receipt, seconds: mined.seconds };
    } catch (error) {
      if (sent.hash !== undefined) {
        console.log(`  ${step}: ${describe(error)}; waiting once more for ${txLink(sent.hash)} instead of sending again`);
        const receipt = await c.publicClient.waitForTransactionReceipt({ hash: sent.hash, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2_000 });
        if (receipt.status !== "success") throw new Error(`${step} was mined but reverted (${txLink(sent.hash)})`);
        tally(action, receipt);
        return { receipt, seconds: seconds(startedAt) };
      }
      if (attempt === 2) throw new Error(`${step} failed twice, nothing reached the network the second time: ${describe(error)}`);
      console.log(`  ${step}: the send failed before reaching the network (${describe(error)}); retrying once`);
      await sleep(RETRY_SEND_AFTER_MS);
    }
  }
}

async function encryptFor(c: Ctx, seat: Seat, label: string, type: "euint8" | "euint64", value: bigint, contractAddress: Address): Promise<{ handle: Hex; proof: Hex }> {
  const sdk = sdkOf(c, seat);
  const input = await withRetry(label, () => sdk.encrypt({ values: [{ type, value }], contractAddress, userAddress: seat.address }));
  const handle = input.encryptedValues[0];
  if (handle === undefined) throw new Error(`${label}: the SDK returned no encrypted value`);
  return { handle, proof: input.inputProof };
}

/** The seat's cUSDT balance as of `block`, opened by its own player. Never held means zero. */
async function balanceAt(c: Ctx, seat: Seat, block: bigint, label: string): Promise<bigint> {
  const handle = await read<Hex>(c, c.token, cusdtAbi, "confidentialBalanceOf", [seat.address], block);
  if (BigInt(handle) === 0n) return 0n;
  return openPrivately(sdkOf(c, seat), label, handle, c.token);
}

async function playHunt(c: Ctx, seat: Seat, kind: Kind): Promise<HuntRecord> {
  const unpaid = kind === "unpaid";
  const fee = unpaid ? UNPAID_SEND : c.entryFee;
  const digs = kind === "live" ? LIVE_DIGS : unpaid ? UNPAID_DIGS : SHOVELS;
  console.log("");
  console.log(`A ${kind} hunt, played by ${seat.address}.`);

  let startedAt = Date.now();
  let balance = await balanceAt(c, seat, await head(c), "open balance");
  report.note(`${seat.label} holds ${cusdt(balance)} cUSDT, decrypted by its player (${seconds(startedAt)} s)`);
  let outfitTx: Hex | undefined;
  if (balance < fee) {
    startedAt = Date.now();
    const outfit = await send(c, seat, "outfit", `outfit ${seat.label}`, (nonce) =>
      seat.sender.walletClient.writeContract({ address: c.outfitter, abi: c.outfitterAbi, functionName: "outfit", args: [], nonce }),
    );
    outfitTx = outfit.receipt.transactionHash;
    const outfitted = await balanceAt(c, seat, outfit.receipt.blockNumber, "open balance after outfit");
    report.check(
      outfitted - balance === c.outfitAmount,
      `outfit: ${seat.label}'s decrypted cUSDT rose by exactly ${cusdt(c.outfitAmount)} (${cusdt(balance)} to ${cusdt(outfitted)})`,
      seconds(startedAt),
      outfitTx,
    );
    balance = outfitted;
    if (balance < fee) throw new Error(`${seat.label} holds only ${cusdt(balance)} cUSDT after the outfit, short of ${cusdt(fee)}`);
  }

  const live = await read<bigint>(c, c.game, c.gameAbi, "liveHuntOf", [seat.address]);
  if (live !== 0n) throw new Error(`${seat.label} already has live hunt ${live}, and the game refuses a second (HuntAlreadyLive)`);

  const feeInput = await encryptFor(c, seat, "encrypt the fee", "euint64", fee, c.token);
  const start = await send(c, seat, unpaid ? "start, unpaid (4 cUSDT sent)" : "start, paid", `start sending ${cusdt(fee)} cUSDT`, (nonce) =>
    seat.sender.walletClient.writeContract({
      address: c.token,
      abi: cusdtAbi,
      functionName: "confidentialTransferAndCall",
      args: [c.game, feeInput.handle, feeInput.proof, "0x"],
      nonce,
    }),
  );
  const started = eventArgs(c.gameAbi, start.receipt, c.game, "HuntStarted");
  const huntId = started[0]?.huntId as bigint | undefined;
  if (started.length !== 1 || huntId === undefined) {
    throw new Error(`the start emitted ${started.length} HuntStarted events, expected 1 (${txLink(start.receipt.transactionHash)})`);
  }
  const entry: HuntRecord = {
    id: safeNumber(huntId),
    player: seat.address,
    kind,
    stage: "Live",
    startBlock: safeNumber(start.receipt.blockNumber),
    finishBlock: 0,
    txs: { ...(outfitTx === undefined ? {} : { outfit: outfitTx }), start: start.receipt.transactionHash },
  };
  c.record.hunts.push(entry);
  saveRecord(c.record);
  c.touched.add(entry.id);
  seat.liveHunt = huntId;
  midHunt = entry;
  report.check(
    isAddressEqual(started[0]!.player as Address, seat.address),
    `hunt ${huntId} started (${kind}): HuntStarted names ${seat.label}`,
    start.seconds,
    start.receipt.transactionHash,
  );

  startedAt = Date.now();
  const afterStart = await balanceAt(c, seat, start.receipt.blockNumber, "open balance after start");
  if (unpaid) {
    report.check(
      afterStart === balance,
      `hunt ${huntId}: ${cusdt(fee)} cUSDT sent instead of the ${cusdt(c.entryFee)} fee, so the hunt is unpaid and cUSDT refunded it: the decrypted balance is unchanged at ${cusdt(afterStart)}`,
      seconds(startedAt),
    );
  } else {
    report.check(
      balance - afterStart === fee,
      `hunt ${huntId}: paid, the decrypted balance fell by exactly the ${cusdt(fee)} cUSDT fee (${cusdt(balance)} to ${cusdt(afterStart)})`,
      seconds(startedAt),
    );
  }

  c.opened.set(entry.id, await digHunt(c, seat, entry, huntId, digs, unpaid));

  if (kind === "live") {
    const closes = BigInt(entry.startBlock) + c.digWindow;
    report.note(
      `hunt ${huntId} is left live with ${digs} digs. Its dig window closes at block ${closes}, about ${minutesFor(c.digWindow)} minutes after its start; from then anyone may finish it, and until someone does it stays live on chain`,
    );
    midHunt = undefined;
    return entry;
  }

  const finish = await send(c, seat, "finish", `hunt ${huntId} finish`, (nonce) =>
    seat.sender.walletClient.writeContract({ address: c.game, abi: c.gameAbi, functionName: "finish", args: [huntId], nonce }),
  );
  entry.stage = "Finished";
  entry.finishBlock = safeNumber(finish.receipt.blockNumber);
  entry.txs.finish = finish.receipt.transactionHash;
  saveRecord(c.record);
  seat.liveHunt = 0n;
  midHunt = undefined;
  const finished = eventArgs(c.gameAbi, finish.receipt, c.game, "HuntFinished");
  report.check(
    finished.length === 1 && finished[0]!.payoutDeferred === false && isAddressEqual(finished[0]!.player as Address, seat.address),
    `hunt ${huntId} finished: HuntFinished names ${seat.label} with the payout sent, not deferred`,
    finish.seconds,
    finish.receipt.transactionHash,
  );
  if (unpaid) {
    startedAt = Date.now();
    const afterFinish = await balanceAt(c, seat, finish.receipt.blockNumber, "open balance after finish");
    report.check(afterFinish === balance, `hunt ${huntId}: the unpaid hunt paid nothing at finish, the decrypted balance is still ${cusdt(afterFinish)}`, seconds(startedAt));
  }
  return entry;
}

/** Digs `digs` squares and returns the clues the player opened. Paid hunts dig with the greedy solver. */
async function digHunt(c: Ctx, seat: Seat, entry: HuntRecord, huntId: bigint, digs: number, unpaid: boolean): Promise<number[]> {
  const sdk = sdkOf(c, seat);
  let candidates = Array.from({ length: 256 }, (_, square) => square);
  let repeat = -1;
  const clues: number[] = [];
  for (let index = 0; index < digs; index++) {
    const padding = !unpaid && repeat >= 0;
    // An unpaid hunt's clue is always the unpaid clue and says nothing, so its squares are drawn at random.
    // After a hit the remaining shovels re-dig that square, so the public trace does not show the win (threat model C6.2).
    const square = unpaid ? randomInt(0, 256) : padding ? repeat : pickSquare(candidates);
    const startedAt = Date.now();
    const input = await encryptFor(c, seat, `encrypt dig ${index + 1}`, "euint8", BigInt(square), c.game);
    const dig = await send(c, seat, "dig", `hunt ${huntId} dig ${index + 1}`, (nonce) =>
      seat.sender.walletClient.writeContract({ address: c.game, abi: c.gameAbi, functionName: "dig", args: [huntId, input.handle, input.proof], nonce }),
    );
    const hash = dig.receipt.transactionHash;
    entry.txs[`dig${index + 1}`] = hash;
    saveRecord(c.record);
    const dug = eventArgs(c.gameAbi, dig.receipt, c.game, "Dug");
    if (dug.length !== 1 || Number(dug[0]!.digIndex) !== index) throw new Error(`dig ${index + 1} emitted an unexpected Dug event (${txLink(hash)})`);
    const clue = Number(await openPrivately(sdk, `open clue ${index + 1}`, dug[0]!.clue as Hex, c.game));
    clues.push(clue);
    const what = padding ? `re-dig of ${squareName(square)} after the hit` : `square ${squareName(square)}`;
    if (unpaid) {
      report.check(clue === c.unpaidClue, `hunt ${huntId} dig ${index + 1}, ${what}: the player opened clue ${clue}, the unpaid clue is ${c.unpaidClue}`, seconds(startedAt), hash);
      continue;
    }
    report.check(clue >= 0 && clue <= HIT, `hunt ${huntId} dig ${index + 1}, ${what}: the player opened clue ${clue}`, seconds(startedAt), hash);
    if (padding) continue;
    if (clue === HIT) {
      repeat = square;
      report.note(`a hit on dig ${index + 1}; the remaining shovels re-dig this square, as the site does`);
      continue;
    }
    candidates = narrow(candidates, square, clue);
    if (candidates.length === 0) {
      report.surprise(`hunt ${huntId}: the clues so far fit no square under the clue rule; the rest of the shovels re-dig the last square`, "0.0");
      repeat = square;
    }
  }
  return clues;
}

/**
 * Requests the reveal, proves the treasure with Zama's signed public decryption, publishes the hunt and
 * checks it as prove-reveal does. Nothing the relayer returns is used before Zama's KMSVerifier, asked by
 * eth_call, confirms the key holders signed exactly those handles and values. Steps already done on
 * chain are not sent again.
 */
async function revealHunt(c: Ctx, seat: Seat, entry: HuntRecord): Promise<void> {
  const huntId = BigInt(entry.id);
  const sdk = sdkOf(c, seat);
  c.touched.add(entry.id);
  console.log("");
  console.log(`Revealing hunt ${huntId} (${entry.kind}, ${seat.address}).`);
  const state = await huntOf(c.publicClient, c.game, c.gameAbi, huntId, await head(c));
  const handles = await handlesOf(c.publicClient, c.game, c.gameAbi, huntId);

  if (state.stage === "Finished") {
    const sent = await send(c, seat, "requestReveal", `hunt ${huntId} requestReveal`, (nonce) =>
      seat.sender.walletClient.writeContract({ address: c.game, abi: c.gameAbi, functionName: "requestReveal", args: [huntId], nonce }),
    );
    entry.stage = "RevealRequested";
    entry.txs.requestReveal = sent.receipt.transactionHash;
    saveRecord(c.record);
    const requested = eventArgs(c.gameAbi, sent.receipt, c.game, "RevealRequested");
    report.check(
      requested.length === 1 && (requested[0]!.treasure as Hex).toLowerCase() === handles.treasure.toLowerCase(),
      `hunt ${huntId} requestReveal: RevealRequested carries the stored treasure handle, which anyone may now decrypt`,
      sent.seconds,
      sent.receipt.transactionHash,
    );
  } else {
    report.note(`hunt ${huntId}: the reveal was already requested (stage ${state.stage}); not sent again`);
  }

  let startedAt = Date.now();
  const opened = await withRetry(`hunt ${huntId} public decrypt of the treasure`, (timeout) =>
    sdk.decryption.decryptPublicValues([handles.treasure], { timeout }),
  );
  const treasure = Number(clearOf(opened.clearValues, handles.treasure));
  const treasureProof = await verifyOnChain(c.publicClient, [handles.treasure], [BigInt(treasure)], opened.decryptionProof);
  const proven = report.check(
    treasureProof.verified,
    `hunt ${huntId}: Zama's relayer opened the treasure as ${squareName(treasure)}, and Zama's KMSVerifier ${treasureProof.verified ? "confirmed by eth_call that the key holders signed exactly that" : `REFUSED it (${treasureProof.detail}); confirmReveal not sent`}`,
    seconds(startedAt),
  );
  if (!proven) return;

  const now = await huntOf(c.publicClient, c.game, c.gameAbi, huntId, await head(c));
  if (now.stage !== "Revealed") {
    const sent = await send(c, seat, "confirmReveal", `hunt ${huntId} confirmReveal`, (nonce) =>
      seat.sender.walletClient.writeContract({
        address: c.game,
        abi: c.gameAbi,
        functionName: "confirmReveal",
        args: [huntId, treasure, opened.decryptionProof],
        nonce,
      }),
    );
    entry.stage = "Revealed";
    entry.txs.confirmReveal = sent.receipt.transactionHash;
    saveRecord(c.record);
    const revealed = eventArgs(c.gameAbi, sent.receipt, c.game, "TreasureRevealed");
    report.check(
      revealed.length === 1 && Number(revealed[0]!.square) === treasure,
      `hunt ${huntId} confirmReveal: the game checked Zama's signatures on chain and emitted TreasureRevealed ${squareName(treasure)}`,
      sent.seconds,
      sent.receipt.transactionHash,
    );
  } else {
    report.note(`hunt ${huntId}: the treasure was already confirmed on chain; not sent again`);
  }

  startedAt = Date.now();
  const stored = await huntOf(c.publicClient, c.game, c.gameAbi, huntId, await head(c));
  report.check(
    stored.stage === "Revealed" && stored.clearTreasure === treasure,
    `hunt ${huntId}: the stored clear treasure (stage ${stored.stage}) equals the decrypted square ${squareName(stored.clearTreasure)}`,
    seconds(startedAt),
  );
  if (!stored.published) {
    const sent = await send(c, seat, "publish", `hunt ${huntId} publish`, (nonce) =>
      seat.sender.walletClient.writeContract({ address: c.game, abi: c.gameAbi, functionName: "publish", args: [huntId], nonce }),
    );
    entry.txs.publish = sent.receipt.transactionHash;
    report.check(
      eventArgs(c.gameAbi, sent.receipt, c.game, "HuntPublished").length === 1,
      `hunt ${huntId} publish: every dug square and clue, the paid flag and the winnings are now decryptable by anyone`,
      sent.seconds,
      sent.receipt.transactionHash,
    );
  } else {
    report.note(`hunt ${huntId}: already published; not sent again`);
  }
  entry.stage = "Revealed";
  saveRecord(c.record);

  const squares = handles.squares.slice(0, stored.digs);
  const clues = handles.clues.slice(0, stored.digs);
  const published = [...squares, ...clues, handles.paid, handles.winnings];
  startedAt = Date.now();
  const everything = await withRetry(`hunt ${huntId} public decrypt of the published hunt`, (timeout) =>
    sdk.decryption.decryptPublicValues(published, { timeout }),
  );
  const values = published.map((handle) => clearOf(everything.clearValues, handle));
  const batch = await verifyOnChain(c.publicClient, published, values, everything.decryptionProof);
  report.check(
    batch.verified,
    `hunt ${huntId}: all ${published.length} published values (${squares.length} squares, ${clues.length} clues, the paid flag, the winnings) opened publicly, and Zama's KMSVerifier ${batch.verified ? "confirmed by one eth_call that the key holders signed exactly them" : `REFUSED them (${batch.detail})`}`,
    seconds(startedAt),
  );
  const paid = clearOf(everything.clearValues, handles.paid) === 1n;
  report.check(paid, `hunt ${huntId}: the paid flag, decrypted publicly, is ${paid}`, "0.0");

  const seen = c.opened.get(entry.id);
  let firstHit = -1;
  for (let index = 0; index < squares.length; index++) {
    startedAt = Date.now();
    const square = Number(values[index]!);
    const publicClue = Number(values[squares.length + index]!);
    const rule = await read<number>(c, c.game, c.gameAbi, "clueOf", [treasure, square]);
    const playerClue = seen?.[index];
    if (firstHit < 0 && square === treasure) firstHit = index;
    report.check(
      rule === publicClue && (playerClue === undefined || playerClue === publicClue),
      `hunt ${huntId} fairness, dig ${index + 1}: square ${squareName(square)}, clueOf(treasure, square) = ${rule}, the public clue = ${publicClue}${playerClue === undefined ? "" : `, the clue the player opened at the dig = ${playerClue}`}`,
      seconds(startedAt),
    );
  }
  startedAt = Date.now();
  const winnings = values[published.length - 1]!;
  const prize = paid && firstHit >= 0 ? await read<bigint>(c, c.game, c.gameAbi, "prizeForDig", [BigInt(firstHit)]) : 0n;
  const rule = !paid ? "0 (unpaid hunt)" : firstHit >= 0 ? `prizeForDig(${firstHit}) = ${cusdt(prize)}` : "0 (no hit)";
  report.check(winnings === prize, `hunt ${huntId}: the winnings, decrypted publicly, are ${cusdt(winnings)} cUSDT and equal ${rule}`, seconds(startedAt));
}

async function waitForBlock(c: Ctx, target: bigint, why: string): Promise<void> {
  let now = await head(c);
  if (now >= target) return;
  console.log("");
  console.log(`Waiting for block ${target} (${why}): the head is ${now}, about ${minutesFor(target - now)} minutes to go.`);
  const giveUpAt = Date.now() + Number(target - now) * WAIT_MS_PER_BLOCK + 600_000;
  let lastProgress = Date.now();
  while (now < target) {
    if (Date.now() > giveUpAt) throw new Error(`block ${target} did not arrive in time (head ${now})`);
    await sleep(6_000);
    now = await head(c);
    if (Date.now() - lastProgress >= PROGRESS_EVERY_MS) {
      console.log(`  block ${now} of ${target}`);
      lastProgress = Date.now();
    }
  }
}

/** A recorded hunt the script means to reveal and publish that has not got there yet. */
function waitingForReveal(entry: HuntRecord): boolean {
  if (entry.kind !== "awaiting" && entry.kind !== "revealed") return false;
  return entry.stage !== "Revealed" || entry.txs.publish === undefined;
}

async function finishReveals(c: Ctx, seats: readonly Seat[]): Promise<void> {
  const waiting = c.record.hunts.filter(waitingForReveal);
  console.log("");
  console.log(`--finish-reveals: ${waiting.length} recorded hunts are waiting for their reveal.`);
  for (const entry of waiting) {
    const now = await head(c);
    const state = await huntOf(c.publicClient, c.game, c.gameAbi, BigInt(entry.id), now);
    if (state.stage === "Live") {
      report.note(`hunt ${entry.id} (${entry.kind}) is still live on chain, so it has nothing to reveal; left alone`);
      continue;
    }
    if (state.stage === "Revealed" && state.published) {
      report.note(`hunt ${entry.id} (${entry.kind}) is already revealed and published on chain; nothing to send`);
      continue;
    }
    const opens = state.finishBlock + c.revealDelay;
    // One past the reveal block, so a node a block behind still accepts requestReveal.
    if (now < opens + 1n) {
      report.note(`hunt ${entry.id} (${entry.kind}): its reveal opens at block ${opens} and the head is ${now}, about ${minutesFor(opens + 1n - now)} minutes to go; left alone`);
      continue;
    }
    const seat = seats.find((s) => isAddressEqual(s.address, entry.player));
    if (seat === undefined) {
      report.surprise(`hunt ${entry.id}: its player ${entry.player} is not in the key file, and only the player may publish; left alone`, "0.0");
      continue;
    }
    await revealHunt(c, seat, entry);
  }
}

function asSeeded(entry: HuntRecord, state: HuntState): boolean {
  switch (entry.kind) {
    case "revealed":
      return state.stage === "Revealed" && state.published && state.digs === SHOVELS;
    case "awaiting":
      // --finish-reveals is the one way the script moves an awaiting hunt on.
      return state.digs === SHOVELS && (state.stage === "Finished" || (state.stage === "Revealed" && state.published && entry.txs.publish !== undefined));
    case "live":
      return state.stage === "Live" && state.digs === LIVE_DIGS;
    case "unpaid":
      return state.stage === "Finished" && state.digs === UNPAID_DIGS;
  }
}

function shows(c: Ctx, state: HuntState, now: bigint): string {
  switch (state.stage) {
    case "Live": {
      const closes = state.startBlock + c.digWindow;
      return `live, ${state.digs} of ${SHOVELS} digs, ${now < closes ? `dig window open until block ${closes}` : "dig window closed, anyone may finish"}`;
    }
    case "Finished": {
      const opens = state.finishBlock + c.revealDelay;
      return `finished, ${now >= opens ? "anyone may request the reveal" : `reveal opens at block ${opens}`}`;
    }
    case "RevealRequested":
      return "reveal requested, treasure not yet confirmed";
    case "Revealed":
      return state.published ? "revealed and published" : "revealed, not published";
    case "None":
      return "unknown";
  }
}

async function finalTable(c: Ctx): Promise<void> {
  const now = await head(c);
  console.log("");
  console.log(`Every recorded hunt, re-read from chain at block ${now}:`);
  const rows: Record<string, string | number | boolean>[] = [];
  const counts = { revealedPublished: 0, awaiting: 0, live: 0, unpaid: 0 };
  for (const entry of c.record.hunts) {
    const state = await huntOf(c.publicClient, c.game, c.gameAbi, BigInt(entry.id), now);
    if (!isAddressEqual(state.player, entry.player)) {
      report.surprise(`hunt ${entry.id}: the chain names player ${state.player} and the record ${entry.player}, so this record is not for this game`, "0.0");
    }
    const seeded = asSeeded(entry, state);
    if (!seeded && c.touched.has(entry.id)) report.surprise(`hunt ${entry.id} (${entry.kind}) did not end this run as seeded: ${shows(c, state, now)}`, "0.0");
    else if (!seeded) report.note(`hunt ${entry.id} (${entry.kind}) has moved on since it was seeded: ${shows(c, state, now)}`);
    if (state.stage === "Revealed" && state.published) counts.revealedPublished++;
    if (entry.kind === "awaiting" && state.stage === "Finished") counts.awaiting++;
    if (entry.kind === "live" && state.stage === "Live") counts.live++;
    if (entry.kind === "unpaid" && state.stage === "Finished") counts.unpaid++;
    rows.push({
      hunt: entry.id,
      kind: entry.kind,
      player: short(entry.player),
      stage: state.stage,
      digs: state.digs,
      published: state.published,
      startBlock: Number(state.startBlock),
      finishBlock: Number(state.finishBlock),
      now: shows(c, state, now),
      asSeeded: seeded ? "yes" : "no",
    });
  }
  console.table(rows);
  console.log(
    `On chain now: ${counts.revealedPublished} revealed and published, ${counts.awaiting} finished and waiting for their reveal, ${counts.live} live, ${counts.unpaid} unpaid, of ${c.record.hunts.length} recorded hunts.`,
  );
}

/** Live hunts last, so each takes a seat no later hunt in this run needs; all others free their seat at finish. */
function assign(plan: Record<Kind, number>, seats: readonly Seat[]): { kind: Kind; seat: Seat }[] {
  const order: Kind[] = [
    ...Array<Kind>(plan.revealed).fill("revealed"),
    ...Array<Kind>(plan.unpaid).fill("unpaid"),
    ...Array<Kind>(plan.awaiting).fill("awaiting"),
    ...Array<Kind>(plan.live).fill("live"),
  ];
  if (order.length === 0) return [];
  const free = seats.filter((seat) => seat.liveHunt === 0n);
  if (free.length === 0) stop("Every seed player already has a live hunt, and the game allows one at a time. Nothing was sent.");
  if (plan.live > free.length) stop(`${plan.live} live hunts need ${plan.live} players with no live hunt; ${free.length} are free. Nothing was sent.`);
  const liveSeats = new Set<Seat>();
  const jobs: { kind: Kind; seat: Seat }[] = [];
  let turn = 0;
  for (const kind of order) {
    let seat: Seat | undefined;
    for (let tries = 0; tries < free.length && seat === undefined; tries++) {
      const candidate = free[turn % free.length]!;
      turn++;
      if (kind !== "live" || !liveSeats.has(candidate)) seat = candidate;
    }
    if (seat === undefined) stop("No free player is left for a live hunt. Nothing was sent.");
    if (kind === "live") liveSeats.add(seat);
    seat.hunts.push(kind);
    jobs.push({ kind, seat });
  }
  return jobs;
}

async function main(): Promise<void> {
  const { positional, options } = parseArgs(process.argv.slice(2), new Set(["--finish-reveals"]));
  for (const name of options.keys()) {
    if (!OPTIONS.has(name)) stop(`Unknown option ${name}. The options are ${[...OPTIONS].join(", ")}. Nothing was sent.`);
  }
  if (positional.length > 0) stop(`Unexpected argument ${positional[0]}. Nothing was sent.`);
  const keyFile = options.get("--key-file");
  if (typeof keyFile !== "string") stop('Give the seed players: npm run seed -- --key-file <path>, a JSON file { "players": ["0x<key>", ...] }. Nothing was sent.');
  const plan = { revealed: countOf(options, "revealed"), awaiting: countOf(options, "awaiting"), live: countOf(options, "live"), unpaid: countOf(options, "unpaid") };
  const finishing = options.get("--finish-reveals") === true;
  const keys = loadKeys(keyFile);
  const record = loadRecord();

  const { game, outfitter, cusdt: token } = loadDeployment();
  const gameAbi = loadAbi("SoloHunt");
  const outfitterAbi = loadAbi("Outfitter");
  const publicClient = await sepoliaClient();
  for (const [name, address] of [["SoloHunt", game], ["Outfitter", outfitter], ["cUSDT", token]] as const) {
    const code = await publicClient.getCode({ address });
    if (!code || code === "0x") stop(`${name} at ${address} has no code on Sepolia. Nothing was sent.`);
  }
  const readGame = <T>(functionName: string): Promise<T> =>
    settled(functionName, () => publicClient.readContract({ address: game, abi: gameAbi, functionName }) as Promise<T>);
  const [entryFee, unpaidClue, revealDelay, digWindow, paused, capacity, huntCount, outfitAmount] = await Promise.all([
    readGame<bigint>("ENTRY_FEE"),
    readGame<number>("UNPAID_CLUE"),
    readGame<bigint>("revealDelay"),
    readGame<bigint>("digWindow"),
    readGame<boolean>("paused"),
    readGame<bigint>("capacityLeft"),
    readGame<bigint>("huntCount"),
    settled("OUTFIT_AMOUNT", () => publicClient.readContract({ address: outfitter, abi: outfitterAbi, functionName: "OUTFIT_AMOUNT" }) as Promise<bigint>),
  ]);
  if (UNPAID_SEND === entryFee) stop(`The entry fee is ${cusdt(entryFee)} cUSDT, the amount the unpaid hunt sends, so it would be paid. Nothing was sent.`);
  const c: Ctx = {
    publicClient,
    game,
    outfitter,
    token,
    gameAbi,
    outfitterAbi,
    entryFee,
    outfitAmount,
    unpaidClue,
    revealDelay,
    digWindow,
    record,
    touched: new Set(),
    opened: new Map(),
  };

  const seats: Seat[] = [];
  for (const key of keys) {
    const s = await sender(publicClient, key);
    const [liveHunt, ethBefore] = await Promise.all([
      read<bigint>(c, game, gameAbi, "liveHuntOf", [s.address]),
      settled("balance", () => publicClient.getBalance({ address: s.address })),
    ]);
    seats.push({ sender: s, address: s.address, label: short(s.address), liveHunt, ethBefore, hunts: [] });
  }

  console.log(`Game ${game}, Outfitter ${outfitter}, cUSDT ${token} on Sepolia.`);
  console.log(`${huntCount} hunts started so far, room for ${capacity} more; reveal delay ${revealDelay} blocks, dig window ${digWindow} blocks.`);
  const total = plan.revealed + plan.awaiting + plan.live + plan.unpaid;
  console.log(
    `Plan: ${plan.revealed} revealed, ${plan.awaiting} awaiting, ${plan.live} live, ${plan.unpaid} unpaid (${total} new hunts); --finish-reveals ${finishing ? "on" : "off"}.`,
  );
  if (total > 0 && paused) stop("The game is paused: new hunts cannot start. Nothing was sent.");
  if (BigInt(total) > capacity) stop(`The bank has room for ${capacity} more hunts, short of ${total} (BankFull). Nothing was sent.`);
  const jobs = assign(plan, seats);
  const reveals = finishing ? record.hunts.filter(waitingForReveal) : [];

  const fees = await publicClient.estimateFeesPerGas();
  console.log(`Seed players, keys from ${keyFile}. These are team wallets: never count them as outside players.`);
  for (const seat of seats) {
    const ownReveals = reveals.filter((entry) => isAddressEqual(entry.player, seat.address)).length;
    const need = (BigInt(seat.hunts.length) * GAS_PER_HUNT + BigInt(ownReveals) * GAS_PER_REVEAL) * fees.maxFeePerGas;
    const recorded = seat.liveHunt === 0n ? "" : record.hunts.some((entry) => entry.id === Number(seat.liveHunt)) ? " (recorded)" : " (NOT in the record)";
    console.log(
      `  ${seat.address}: ${formatEther(seat.ethBefore)} ETH, ${seat.liveHunt === 0n ? "no live hunt" : `live hunt ${seat.liveHunt}${recorded}`}, plays ${seat.hunts.length > 0 ? seat.hunts.join(", ") : "nothing new"}`,
    );
    if (seat.ethBefore < need) stop(`${seat.address} holds ${formatEther(seat.ethBefore)} Sepolia ETH and needs at least ${formatEther(need)}. Nothing was sent.`);
  }
  console.log(`Fee cap ${fees.maxFeePerGas} wei per gas.`);

  // The team wallets go on record before the first send, so they are listed even if the run stops early.
  for (const seat of seats) {
    if (!record.players.some((player) => isAddressEqual(player, seat.address))) record.players.push(seat.address);
  }
  saveRecord(record);

  try {
    if (finishing) await finishReveals(c, seats);

    // The revealed hunts go first and the unpaid ones play while their reveal delay runs, so they all
    // share one wait. The awaiting and live hunts go last, so they stay at their stage as long as possible.
    for (const job of jobs.filter((j) => j.kind === "revealed")) unrevealed.push(await playHunt(c, job.seat, "revealed"));
    for (const job of jobs.filter((j) => j.kind === "unpaid")) await playHunt(c, job.seat, "unpaid");
    if (unrevealed.length > 0) {
      const last = BigInt(Math.max(...unrevealed.map((entry) => entry.finishBlock)));
      // One past the reveal block, so a node a block behind still accepts requestReveal.
      await waitForBlock(c, last + revealDelay + 1n, `the reveal delay of the ${unrevealed.length} revealed hunts`);
      for (const entry of [...unrevealed]) {
        await revealHunt(c, seats.find((seat) => isAddressEqual(seat.address, entry.player))!, entry);
        unrevealed = unrevealed.filter((other) => other !== entry);
      }
    }
    for (const job of jobs.filter((j) => j.kind === "awaiting")) {
      const entry = await playHunt(c, job.seat, "awaiting");
      report.note(
        `hunt ${entry.id} waits for its reveal: anyone may request it from block ${BigInt(entry.finishBlock) + revealDelay}, about ${minutesFor(revealDelay)} minutes from its finish; until then its treasure stays secret`,
      );
    }
    for (const job of jobs.filter((j) => j.kind === "live")) await playHunt(c, job.seat, "live");

    await finalTable(c);

    console.log("");
    console.log("Gas and fees this run, by action:");
    console.table(
      [...spent].map(([action, { gas, wei }]) => ({
        action,
        sends: gas.length,
        averageGas: (gas.reduce((a, b) => a + b, 0n) / BigInt(gas.length)).toString(),
        averageFeeEth: formatEther(wei.reduce((a, b) => a + b, 0n) / BigInt(wei.length)),
      })),
    );
    let totalSpent = 0n;
    const ethRows: Record<string, string>[] = [];
    for (const seat of seats) {
      const after = await settled("balance", () => publicClient.getBalance({ address: seat.address }));
      totalSpent += seat.ethBefore - after;
      ethRows.push({ player: seat.address, ethBefore: formatEther(seat.ethBefore), ethAfter: formatEther(after), spent: formatEther(seat.ethBefore - after) });
    }
    console.table(ethRows);
    console.log(`Sepolia ETH spent by the seed players this run: ${formatEther(totalSpent)}.`);
  } finally {
    for (const seat of seats) seat.sdk?.terminate();
  }
  console.log("");
  console.log(`${tallyLine()}. Record: deployments/sepolia-seed.json. The seed players are team wallets: never count them as outside players.`);
  process.exit(report.surprises > 0 ? 1 : 0);
}

main().catch((error: unknown) => {
  console.log("");
  console.log(`seed stopped: ${describe(error)}`);
  console.log(tallyLine());
  if (midHunt !== undefined) {
    console.log(`Hunt ${midHunt.id} (${midHunt.kind}) is still live, recorded up to its last mined step. A rerun leaves it alone; its player can finish it, or anyone can once its dig window closes.`);
  }
  if (unrevealed.length > 0) {
    console.log(`Hunts ${unrevealed.map((entry) => entry.id).join(", ")} are recorded but not yet revealed: rerun with --finish-reveals once their reveal blocks pass.`);
  }
  console.log("Every mined step is in deployments/sepolia-seed.json, and a rerun repeats none of them.");
  process.exit(1);
});
