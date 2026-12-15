import type { ZamaSDK } from "@zama-fhe/sdk";
import { type AbiEvent, type Address, type Hex, type PublicClient, BaseError, ContractFunctionRevertedError, isAddressEqual } from "viem";
// Straight from the ABI file rather than contracts.ts, so a page can read the island without the solo game's ABI.
import { abi as islandAbi, address as ISLAND_ADDRESS, deployBlock as ISLAND_DEPLOY_BLOCK } from "../../data/abi/SharedIsland.ts";
import { type Checked, PublicDecryptError, encodeWords, kmsAccepts, publicDecrypt } from "./reveal.ts";

/*
 * The shared island as anyone can read it, with no sign-in (ARCHITECTURE j3, j6 and j9): the round and its books
 * from storage at one block, the round's events checked against that storage, and the public values (pot, marker)
 * opened through Zama and checked with KMSVerifier. Nothing here sends a transaction or needs a permit.
 */

/** 1 open, 2 won, 3 reveal requested, 4 revealed. */
export type RoundStage = 1 | 2 | 3 | 4;

export type RoundChain = {
  roundId: bigint;
  stage: RoundStage;
  /** Null while the round is open. */
  winner: Address | null;
  /** 0 while the round is open. */
  winningBook: number;
  /** Books bought in the round, counted or not. */
  books: number;
  openBlock: bigint;
  /** Null while the round is open. */
  settleBlock: bigint | null;
  payoutPending: boolean;
  /** Set only at stage 4, where only a passing signature check can have stored it. */
  clearTreasure: number | null;
  handles: { treasure: Hex; marker: Hex; pot: Hex };
  /** The one block every read used. */
  readAt: bigint;
  /** settleBlock + revealDelay, null while the round is open. */
  revealAt: bigint | null;
};

export type IslandChain = {
  readAt: bigint;
  paused: boolean;
  /** 0 when no round is open, which happens only after a settle made while new rounds were paused. */
  openRoundId: bigint;
  roundCount: bigint;
  bookCount: number;
  round: RoundChain | null;
  /** The newest round that is no longer open, or null before the first settle. */
  last: RoundChain | null;
};

export type BookChain = {
  bookId: number;
  player: Address;
  roundId: bigint;
  digs: number;
  published: boolean;
  /** squares, clues and markers cut to `digs`. */
  handles: { counted: Hex; squares: Hex[]; clues: Hex[]; markers: Hex[] };
};

type Place = { block: bigint; logIndex: number; tx: Hex };

export type RoundEntry = Place &
  (
    | { kind: "opened"; pot: Hex }
    | { kind: "book"; bookId: number; player: Address; pot: Hex }
    | { kind: "dig"; bookId: number; digIndex: number; clue: Hex; marker: Hex }
    | { kind: "sponsor"; sponsor: Address; amount: bigint; pot: Hex }
  );

export type RoundLog = {
  roundId: bigint;
  /** In chain order. Every book entry matches bookOf and every dig entry the handles storage holds for it. */
  entries: RoundEntry[];
  /** True when the entries account for every book and dig in storage and end on the stored pot and marker. */
  complete: boolean;
  /** The last block the log read covered. */
  scannedTo: bigint;
};

export type SettlePlace = { roundId: bigint; bookId: number; digIndex: number; marker: Hex };

export const SHOVELS = 6;
export const POT_SHARE = 4_500_000n;
export const UNCOUNTED_CLUE = 7;

const ISLAND = { address: ISLAND_ADDRESS, abi: islandAbi } as const;
const LOG_WINDOW_BLOCKS = 5_000n;
const LOG_READS_AT_ONCE = 6;
/** A later read starts this many blocks before the last one ended, so a short reorganisation is read again. */
const LOG_OVERLAP_BLOCKS = 20n;
const READ_TRIES = 3;
const POLL_MS = 2_000;
/** Bytes of calldata per eth_call; a round's books are read in as few calls as this allows. */
const MULTICALL_BYTES = 16_384;
const MAX_ID_DIGITS = 78;
const MAX_UINT32 = 2n ** 32n - 1n;
const MAX_UINT64 = 2n ** 64n - 1n;
const HANDLE = /^0x[0-9a-fA-F]{64}$/;

function eventOf(name: string): AbiEvent {
  const found = islandAbi.find((item) => item.type === "event" && item.name === name);
  if (found === undefined) throw new Error(`SharedIsland has no ${name} event`);
  return found as AbiEvent;
}

const ROUND_EVENTS = [eventOf("RoundOpened"), eventOf("BookBought"), eventOf("Dug"), eventOf("Sponsored")];
const ROUND_WON = eventOf("RoundWon");

/** The round id is outside 1 to roundCount, so the island holds no such round. */
export class UnknownRoundError extends Error {
  constructor() {
    super("There is no round with that number.");
    this.name = "UnknownRoundError";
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

function sameHandle(a: Hex, b: Hex): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** A read a lagging node refuses is tried again at a fresh block, three times in all. */
async function withRetry<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (error instanceof UnknownRoundError || isDecodedRevert(error) || attempt === READ_TRIES) throw error;
      await sleep(POLL_MS);
    }
  }
}

/**
 * A round id from a URL: only a whole decimal number from 1 to `roundCount`, written with ASCII digits and no
 * sign, exponent, spaces or leading zeros. Anything else, null included, is null.
 */
export function parseRoundId(input: string | null, roundCount: bigint): bigint | null {
  if (input === null || input.length > MAX_ID_DIGITS || !/^[1-9][0-9]*$/.test(input)) return null;
  const roundId = BigInt(input);
  return roundId <= roundCount ? roundId : null;
}

async function roundAt(client: PublicClient, roundId: bigint, readAt: bigint, revealDelay: bigint): Promise<RoundChain> {
  const [[stage, winner, winningBook, books, openBlock, settleBlock, payoutPending, clearTreasure], [treasure, marker, pot]] = await client.multicall({
    contracts: [
      { ...ISLAND, functionName: "roundOf", args: [roundId] },
      { ...ISLAND, functionName: "roundHandlesOf", args: [roundId] },
    ],
    allowFailure: false,
    blockNumber: readAt,
  });
  if (stage < 1 || stage > 4) throw new UnknownRoundError();
  const open = stage === 1;
  return {
    roundId,
    stage: stage as RoundStage,
    winner: open ? null : winner,
    winningBook: open ? 0 : winningBook,
    books,
    openBlock,
    settleBlock: open ? null : settleBlock,
    payoutPending,
    clearTreasure: stage === 4 ? clearTreasure : null,
    handles: { treasure, marker, pot },
    readAt,
    revealAt: open ? null : settleBlock + revealDelay,
  };
}

/**
 * The island at one block: whether new books are paused, the counters, the open round and the newest round that
 * is over. Rounds settle in order and at most one is open, so the newest finished round is the one before the
 * open round, or the last round of all when none is open.
 */
export function readIsland(client: PublicClient): Promise<IslandChain> {
  return withRetry(async () => {
    const readAt = await client.getBlockNumber({ cacheTime: 0 });
    const [openRoundId, roundCount, bookCount, paused, revealDelay] = await client.multicall({
      contracts: [
        { ...ISLAND, functionName: "openRoundId" },
        { ...ISLAND, functionName: "roundCount" },
        { ...ISLAND, functionName: "bookCount" },
        { ...ISLAND, functionName: "paused" },
        { ...ISLAND, functionName: "revealDelay" },
      ],
      allowFailure: false,
      blockNumber: readAt,
    });
    const lastId = openRoundId === 0n ? roundCount : openRoundId - 1n;
    const [round, last] = await Promise.all([
      openRoundId === 0n ? null : roundAt(client, openRoundId, readAt, revealDelay),
      lastId === 0n ? null : roundAt(client, lastId, readAt, revealDelay),
    ]);
    return { readAt, paused, openRoundId, roundCount, bookCount, round, last };
  });
}

/** One round at one block. Throws UnknownRoundError for an id outside 1 to roundCount. */
export function readRound(client: PublicClient, roundId: bigint): Promise<RoundChain> {
  return withRetry(async () => {
    const readAt = await client.getBlockNumber({ cacheTime: 0 });
    const [roundCount, revealDelay] = await client.multicall({
      contracts: [
        { ...ISLAND, functionName: "roundCount" },
        { ...ISLAND, functionName: "revealDelay" },
      ],
      allowFailure: false,
      blockNumber: readAt,
    });
    if (roundId < 1n || roundId > roundCount) throw new UnknownRoundError();
    return roundAt(client, roundId, readAt, revealDelay);
  });
}

/** Books as storage holds them at `blockNumber`, in the order of `bookIds`. A book never bought reverts UnknownBook. */
export async function readBooks(client: PublicClient, bookIds: readonly number[], blockNumber: bigint): Promise<BookChain[]> {
  if (bookIds.length === 0) return [];
  const contracts = bookIds.flatMap((bookId) => [
    { ...ISLAND, functionName: "bookOf", args: [bookId] } as const,
    { ...ISLAND, functionName: "bookHandlesOf", args: [bookId] } as const,
  ]);
  const answers = (await client.multicall({ contracts, allowFailure: false, blockNumber, batchSize: MULTICALL_BYTES })) as unknown[];
  return bookIds.map((bookId, i) => {
    const [player, roundId, digs, published] = answers[2 * i] as readonly [Address, bigint, number, boolean];
    const [counted, squares, clues, markers] = answers[2 * i + 1] as readonly [Hex, readonly Hex[], readonly Hex[], readonly Hex[]];
    if (digs > SHOVELS || squares.length < digs || clues.length < digs || markers.length < digs) throw new Error("a book holds more digs than shovels");
    return {
      bookId,
      player,
      roundId,
      digs,
      published,
      handles: { counted, squares: squares.slice(0, digs), clues: clues.slice(0, digs), markers: markers.slice(0, digs) },
    };
  });
}

/**
 * Every book of the open round, from storage alone. Book ids run across rounds and books are only ever bought in
 * the open round, so the open round's books are the last `round.books` ids. Empty when no round is open.
 */
export function openRoundBooks(client: PublicClient, island: IslandChain): Promise<BookChain[]> {
  const round = island.round;
  if (round === null || round.books === 0) return Promise.resolve([]);
  const first = island.bookCount - round.books + 1;
  if (first < 1) throw new Error("the open round holds more books than the island");
  const ids = Array.from({ length: round.books }, (_, i) => first + i);
  return withRetry(async () => {
    const books = await readBooks(client, ids, island.readAt);
    if (books.some((book) => book.roundId !== round.roundId)) throw new Error("a book outside the open round is in its range");
    return books;
  });
}

function hexOf(value: unknown): Hex | null {
  return typeof value === "string" && HANDLE.test(value) ? (value as Hex) : null;
}

function entryOf(eventName: unknown, args: Record<string, unknown>, place: Place): RoundEntry | null {
  const pot = hexOf(args.pot);
  if (eventName === "RoundOpened") return pot === null ? null : { ...place, kind: "opened", pot };
  if (eventName === "BookBought") {
    if (pot === null || typeof args.bookId !== "number" || typeof args.player !== "string") return null;
    return { ...place, kind: "book", bookId: args.bookId, player: args.player as Address, pot };
  }
  if (eventName === "Dug") {
    const clue = hexOf(args.clue);
    const marker = hexOf(args.marker);
    if (clue === null || marker === null || typeof args.bookId !== "number" || typeof args.digIndex !== "number") return null;
    return { ...place, kind: "dig", bookId: args.bookId, digIndex: args.digIndex, clue, marker };
  }
  if (eventName === "Sponsored") {
    if (pot === null || typeof args.sponsor !== "string" || typeof args.amount !== "bigint") return null;
    return { ...place, kind: "sponsor", sponsor: args.sponsor as Address, amount: args.amount, pot };
  }
  return null;
}

function inChainOrder(a: Place, b: Place): number {
  if (a.block !== b.block) return a.block < b.block ? -1 : 1;
  return a.logIndex - b.logIndex;
}

/**
 * The round's RoundOpened, BookBought, Dug and Sponsored logs between two blocks, from the island's own address
 * only (threat model C9.2): any contract can emit an event with the same signature. One request per window of
 * 5,000 blocks carries all four events; the round is picked out here.
 */
async function scanRound(client: PublicClient, roundId: bigint, fromBlock: bigint, toBlock: bigint): Promise<RoundEntry[]> {
  const windows: { fromBlock: bigint; toBlock: bigint }[] = [];
  for (let from = fromBlock; from <= toBlock; from += LOG_WINDOW_BLOCKS) {
    const last = from + LOG_WINDOW_BLOCKS - 1n;
    windows.push({ fromBlock: from, toBlock: last < toBlock ? last : toBlock });
  }
  const found: RoundEntry[] = [];
  for (let i = 0; i < windows.length; i += LOG_READS_AT_ONCE) {
    const batch = await Promise.all(
      windows.slice(i, i + LOG_READS_AT_ONCE).map((window) => client.getLogs({ address: ISLAND_ADDRESS, events: ROUND_EVENTS, ...window, strict: true })),
    );
    for (const log of batch.flat()) {
      if (!isAddressEqual(log.address, ISLAND_ADDRESS) || log.blockNumber === null || log.logIndex === null || log.transactionHash === null) continue;
      const { eventName, args } = log as unknown as { eventName: unknown; args: Record<string, unknown> };
      if (args === undefined || args.roundId !== roundId) continue;
      const entry = entryOf(eventName, args, { block: log.blockNumber, logIndex: log.logIndex, tx: log.transactionHash });
      if (entry !== null) found.push(entry);
    }
  }
  return found;
}

/**
 * Keeps only what storage backs, in chain order. A book entry stands when bookOf names the same player in this
 * round; a dig entry when exactly one log carries the clue and marker handles storage holds for that dig, since a
 * reorganised dig leaves a stale log behind. `complete` says the entries then account for every book and dig the
 * round holds, begin with the round's opening and end on the stored pot and marker.
 */
export function verifyEntries(raw: readonly RoundEntry[], round: RoundChain, books: readonly BookChain[], scannedTo: bigint): RoundLog {
  const byId = new Map(books.filter((book) => book.roundId === round.roundId).map((book) => [book.bookId, book]));
  const unique = new Map<string, RoundEntry>();
  for (const entry of raw) unique.set(`${entry.tx.toLowerCase()}:${entry.logIndex}`, entry);
  const ordered = [...unique.values()].sort(inChainOrder);

  const backed = ordered.filter((entry) => {
    if (entry.kind === "book") {
      const book = byId.get(entry.bookId);
      return book !== undefined && isAddressEqual(book.player, entry.player);
    }
    if (entry.kind === "dig") {
      const book = byId.get(entry.bookId);
      if (book === undefined || entry.digIndex >= book.digs) return false;
      return sameHandle(book.handles.clues[entry.digIndex]!, entry.clue) && sameHandle(book.handles.markers[entry.digIndex]!, entry.marker);
    }
    return true;
  });
  const times = new Map<string, number>();
  const keyOf = (entry: RoundEntry) => (entry.kind === "book" ? `book:${entry.bookId}` : entry.kind === "dig" ? `dig:${entry.bookId}:${entry.digIndex}` : entry.kind === "opened" ? "opened" : null);
  for (const entry of backed) {
    const key = keyOf(entry);
    if (key !== null) times.set(key, (times.get(key) ?? 0) + 1);
  }
  const entries = backed.filter((entry) => {
    const key = keyOf(entry);
    return key === null || times.get(key) === 1;
  });

  const bookEntries = entries.filter((entry) => entry.kind === "book").length;
  const digEntries = entries.filter((entry) => entry.kind === "dig");
  const pots = entries.filter((entry) => entry.kind !== "dig");
  const digsStored = [...byId.values()].reduce((sum, book) => sum + book.digs, 0);
  const lastPot = pots.at(-1);
  const lastDig = digEntries.at(-1);
  const complete =
    byId.size === round.books &&
    bookEntries === round.books &&
    digEntries.length === digsStored &&
    entries[0]?.kind === "opened" &&
    lastPot !== undefined &&
    sameHandle(lastPot.pot, round.handles.pot) &&
    (lastDig === undefined || sameHandle(lastDig.marker, round.handles.marker));
  return { roundId: round.roundId, entries, complete, scannedTo };
}

/**
 * The round's events, checked against storage (j3). Every book, dig and deposit lands between the round's opening
 * and its settle, so only those blocks are read. With `previous`, only the blocks since that read are fetched; if
 * the result does not add up, the whole range is read once more. `books` are the round's books as storage holds
 * them at `round.readAt`; without them they are found from the BookBought logs.
 */
export async function readRoundLog(
  client: PublicClient,
  round: RoundChain,
  options: { books?: readonly BookChain[]; previous?: RoundLog | null } = {},
): Promise<RoundLog> {
  const toBlock = round.settleBlock ?? round.readAt;
  const previous = options.previous !== undefined && options.previous !== null && options.previous.roundId === round.roundId ? options.previous : null;

  const build = async (raw: RoundEntry[]): Promise<RoundLog> => {
    let books = options.books;
    if (books === undefined) {
      const ids = [...new Set(raw.flatMap((entry) => (entry.kind === "book" ? [entry.bookId] : [])))].sort((a, b) => a - b);
      books = await readBooks(client, ids, round.readAt);
    }
    return verifyEntries(raw, round, books, toBlock);
  };

  if (previous !== null && previous.scannedTo >= round.openBlock) {
    const overlapFrom = previous.scannedTo - LOG_OVERLAP_BLOCKS;
    const from = overlapFrom > round.openBlock ? overlapFrom : round.openBlock;
    const fresh = from <= toBlock ? await scanRound(client, round.roundId, from, toBlock) : [];
    const log = await build([...previous.entries, ...fresh]);
    if (log.complete) return log;
  }
  return build(await scanRound(client, round.roundId, round.openBlock, toBlock));
}

/**
 * A round whole, for a check (j9): its events over its whole life, checked against storage, and its books as
 * storage holds them at `round.readAt`. Storage does not list a finished round's books, so they are found from the
 * BookBought logs; `log.complete` then says storage backs every one of them and none is missing.
 */
export function readRoundBooks(client: PublicClient, round: RoundChain): Promise<{ log: RoundLog; books: BookChain[] }> {
  return withRetry(async () => {
    const toBlock = round.settleBlock ?? round.readAt;
    const raw = await scanRound(client, round.roundId, round.openBlock, toBlock);
    const ids = [...new Set(raw.flatMap((entry) => (entry.kind === "book" ? [entry.bookId] : [])))].sort((a, b) => a - b);
    const books = (await readBooks(client, ids, round.readAt)).filter((book) => book.roundId === round.roundId);
    return { log: verifyEntries(raw, round, books, toBlock), books };
  });
}

/**
 * The pot handles just before and just after a book was bought (j4): the book's own BookBought log, and the log
 * ahead of it in the round that carries a pot. Null when the log does not hold both.
 */
export function potsAround(log: RoundLog, bookId: number): { before: Hex; after: Hex } | null {
  const pots = log.entries.filter((entry) => entry.kind !== "dig");
  const at = pots.findIndex((entry) => entry.kind === "book" && entry.bookId === bookId);
  const own = pots[at];
  const ahead = pots[at - 1];
  if (at < 1 || own === undefined || ahead === undefined) return null;
  return { before: ahead.pot, after: own.pot };
}

/** Counted when the pot grew by exactly 4.5 cUSDT, not counted when it did not move, and unknown otherwise. */
export function countedFrom(before: bigint, after: bigint): boolean | null {
  if (after - before === POT_SHARE) return true;
  if (after === before) return false;
  return null;
}

/**
 * Where anyone can point a settle (j6): the newest dig of the round, whose stored marker is the round's own. Null
 * when the round has no dig yet or the log is behind the chain.
 */
export function settlePlace(round: RoundChain, log: RoundLog): SettlePlace | null {
  const digs = log.entries.filter((entry) => entry.kind === "dig");
  const last = digs.at(-1);
  if (round.stage !== 1 || log.roundId !== round.roundId || last === undefined) return null;
  if (!sameHandle(last.marker, round.handles.marker)) return null;
  return { roundId: round.roundId, bookId: last.bookId, digIndex: last.digIndex, marker: last.marker };
}

export type OpenedPublicly = { values: bigint[]; proof: Hex; verified: boolean };

/**
 * Opens public values through Zama and asks KMSVerifier whether the key holders signed exactly these values, as
 * this site encodes them, for exactly these handles (threat model C9.1). Each value must fit `max`, or the answer
 * is refused before it is shown. `verified` false means: show it as unverified, and act on nothing.
 */
export async function openPublicly(client: PublicClient, sdk: ZamaSDK, handles: readonly Hex[], max: bigint): Promise<OpenedPublicly> {
  if (handles.length === 0 || handles.some((handle) => !HANDLE.test(handle))) throw new PublicDecryptError("not a handle");
  const opened = await publicDecrypt(sdk, handles);
  if (opened.values.some((value) => value < 0n || value > max)) throw new PublicDecryptError("the relayer returned a value out of range");
  const verified = await kmsAccepts(client, handles, encodeWords(opened.values), opened.proof);
  return { values: opened.values, proof: opened.proof, verified };
}

/** One marker, alone in its request, so its proof is the one `settle` checks on chain: 0, or the winning book. */
export async function openMarker(client: PublicClient, sdk: ZamaSDK, marker: Hex): Promise<{ winningBook: number; proof: Hex; verified: boolean }> {
  const opened = await openPublicly(client, sdk, [marker], MAX_UINT32);
  return { winningBook: Number(opened.values[0]!), proof: opened.proof, verified: opened.verified };
}

/** Pot handles in one request, each a cUSDT amount in base units. */
export async function openPots(client: PublicClient, sdk: ZamaSDK, pots: readonly Hex[]): Promise<Checked<bigint>[]> {
  const opened = await openPublicly(client, sdk, pots, MAX_UINT64);
  return opened.values.map((value) => ({ value, verified: opened.verified }));
}

export type OpenedMarker = { winningBook: number; proof: Hex; verified: boolean };

/** A page's store of opened public values. */
export type PublicValues = {
  marker(client: PublicClient, sdk: ZamaSDK, handle: Hex): Promise<OpenedMarker>;
  pots(client: PublicClient, sdk: ZamaSDK, handles: readonly Hex[]): Promise<Checked<bigint>[]>;
};

/** Where verified answers outlive a reload: the browser's sessionStorage, or anything shaped like it. */
export type KeptAnswers = { getItem(key: string): string | null; setItem(key: string, value: string): void };

/** How long a failed or unverified answer stands before the relayer is asked for that handle again. */
export const ASK_AGAIN_AFTER_MS = 60_000;

const KEPT_KEY_PREFIX = "soodu:public";

type Kept<T> = { asked: Promise<T>; askAgainAt: number | null };
/** One relayer answer as it is kept: the handles of the request in order, their values, and the proof over them all. */
type Answer = { handles: Hex[]; values: bigint[]; proof: Hex };

/**
 * Public values by handle, for one page (j3). A handle's value never changes, so the watch, a buy, a counted check
 * and a settle all share one relayer request per handle, and readers who ask while it is in flight wait on the
 * same request. A verified answer is kept for good. A failed or unverified one is handed to every reader for a
 * minute and then asked for again, so a relayer in trouble is not asked on every new block. `now` is the clock.
 *
 * With `storage`, a verified answer is also written there with its proof, and a later page takes it from there
 * instead of asking the relayer. It is never trusted as stored: KMSVerifier must accept the stored values and
 * proof for the stored handles again, by eth_call, before anything is shown (threat model C9.1).
 */
export function publicValues(options: { now?: () => number; storage?: KeptAnswers | null } = {}): PublicValues {
  const now = options.now ?? Date.now;
  const storage = options.storage ?? null;
  const markers = new Map<string, Kept<OpenedMarker>>();
  const pots = new Map<string, Kept<Checked<bigint>>>();

  function keep<T extends { verified: boolean }>(store: Map<string, Kept<T>>, key: string, asked: Promise<T>): void {
    const kept: Kept<T> = { asked, askAgainAt: null };
    store.set(key, kept);
    const standFor = () => {
      kept.askAgainAt = now() + ASK_AGAIN_AFTER_MS;
    };
    asked.then((opened) => {
      if (!opened.verified) standFor();
    }, standFor);
  }

  function standing<T>(store: Map<string, Kept<T>>, key: string): Promise<T> | undefined {
    const kept = store.get(key);
    if (kept === undefined) return undefined;
    if (kept.askAgainAt !== null && now() >= kept.askAgainAt) {
      store.delete(key);
      return undefined;
    }
    return kept.asked;
  }

  function remember(answer: Answer): void {
    if (storage === null) return;
    try {
      const text = JSON.stringify({ handles: answer.handles, values: answer.values.map(String), proof: answer.proof });
      for (const handle of answer.handles) storage.setItem(`${KEPT_KEY_PREFIX}:${handle.toLowerCase()}`, text);
    } catch {
      // Storage can be full or blocked; the next page then asks the relayer again.
    }
  }

  /** The stored answer that covers `handle`, when its shape is right and KMSVerifier accepts it again. */
  async function recall(client: PublicClient, handle: string, max: bigint): Promise<Answer | null> {
    if (storage === null) return null;
    let stored: unknown;
    try {
      const raw = storage.getItem(`${KEPT_KEY_PREFIX}:${handle}`);
      if (raw === null) return null;
      stored = JSON.parse(raw);
    } catch {
      return null;
    }
    const { handles, values, proof } = (stored ?? {}) as { handles?: unknown; values?: unknown; proof?: unknown };
    if (!Array.isArray(handles) || !Array.isArray(values) || handles.length === 0 || handles.length !== values.length || typeof proof !== "string") return null;
    if (!handles.every((h) => typeof h === "string" && HANDLE.test(h)) || !handles.some((h) => (h as string).toLowerCase() === handle)) return null;
    if (!values.every((v) => typeof v === "string" && /^(0|[1-9][0-9]{0,19})$/.test(v))) return null;
    const answer: Answer = { handles: handles as Hex[], values: (values as string[]).map(BigInt), proof: proof as Hex };
    if (answer.values.some((value) => value > max)) return null;
    return (await kmsAccepts(client, answer.handles, encodeWords(answer.values), answer.proof)) ? answer : null;
  }

  async function markerOf(client: PublicClient, sdk: ZamaSDK, handle: Hex): Promise<OpenedMarker> {
    const stored = await recall(client, handle.toLowerCase(), MAX_UINT32);
    // Only an answer for this marker alone will do: its proof is the one a settle carries.
    if (stored !== null && stored.handles.length === 1) return { winningBook: Number(stored.values[0]!), proof: stored.proof, verified: true };
    const found = await openMarker(client, sdk, handle);
    if (found.verified) remember({ handles: [handle], values: [BigInt(found.winningBook)], proof: found.proof });
    return found;
  }

  /** The pots of `keys`, in order: from storage where a verified answer covers one, the rest in one relayer request. */
  async function potsOf(client: PublicClient, sdk: ZamaSDK, keys: readonly Hex[]): Promise<Checked<bigint>[]> {
    const known = new Map<string, bigint>();
    for (const key of keys) {
      if (known.has(key)) continue;
      const stored = await recall(client, key, MAX_UINT64);
      stored?.handles.forEach((handle, i) => known.set(handle.toLowerCase(), stored.values[i]!));
    }
    const asking = keys.filter((key) => !known.has(key));
    let verified = true;
    if (asking.length > 0) {
      const answer = await openPublicly(client, sdk, asking, MAX_UINT64);
      verified = answer.verified;
      asking.forEach((key, i) => known.set(key, answer.values[i]!));
      if (verified) remember({ handles: asking, values: answer.values, proof: answer.proof });
    }
    return keys.map((key) => ({ value: known.get(key)!, verified: verified || !asking.includes(key) }));
  }

  return {
    marker(client, sdk, handle) {
      const key = handle.toLowerCase();
      const known = standing(markers, key);
      if (known !== undefined) return known;
      const asked = markerOf(client, sdk, handle);
      keep(markers, key, asked);
      return asked;
    },
    pots(client, sdk, handles) {
      const missing = [...new Set(handles.map((handle) => handle.toLowerCase() as Hex))].filter((key) => standing(pots, key) === undefined);
      if (missing.length > 0) {
        const asked = potsOf(client, sdk, missing);
        missing.forEach((key, i) => keep(pots, key, asked.then((opened) => opened[i]!)));
      }
      return Promise.all(handles.map((handle) => pots.get(handle.toLowerCase())!.asked));
    },
  };
}

export type Wins = { player: Address; roundIds: bigint[]; scannedTo: bigint };

/**
 * j7: the rounds `player` won, from the island's own RoundWon logs that name them as winner, read from the deploy
 * block in windows of 5,000 blocks. With `previous` for the same player, only the blocks since that read are
 * fetched. A log only says where to look: pendingPayouts checks every round against storage.
 */
export async function readWins(client: PublicClient, player: Address, toBlock: bigint, previous: Wins | null = null): Promise<Wins> {
  const kept = previous !== null && isAddressEqual(previous.player, player) ? previous : null;
  const overlapFrom = kept === null ? ISLAND_DEPLOY_BLOCK : kept.scannedTo - LOG_OVERLAP_BLOCKS;
  const fromBlock = overlapFrom > ISLAND_DEPLOY_BLOCK ? overlapFrom : ISLAND_DEPLOY_BLOCK;
  const windows: { fromBlock: bigint; toBlock: bigint }[] = [];
  for (let from = fromBlock; from <= toBlock; from += LOG_WINDOW_BLOCKS) {
    const last = from + LOG_WINDOW_BLOCKS - 1n;
    windows.push({ fromBlock: from, toBlock: last < toBlock ? last : toBlock });
  }
  const won = new Set<bigint>(kept?.roundIds ?? []);
  for (let i = 0; i < windows.length; i += LOG_READS_AT_ONCE) {
    const batch = await Promise.all(
      windows.slice(i, i + LOG_READS_AT_ONCE).map((window) => client.getLogs({ address: ISLAND_ADDRESS, event: ROUND_WON, args: { winner: player }, ...window, strict: true })),
    );
    for (const log of batch.flat()) {
      if (!isAddressEqual(log.address, ISLAND_ADDRESS)) continue;
      const { eventName, args } = log as unknown as { eventName: unknown; args: Record<string, unknown> | undefined };
      if (eventName !== "RoundWon" || args === undefined || typeof args.roundId !== "bigint" || typeof args.winner !== "string") continue;
      if (isAddressEqual(args.winner as Address, player)) won.add(args.roundId);
    }
  }
  return { player, roundIds: [...won].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), scannedTo: toBlock };
}

/** j7: of the rounds a player won, those whose pot cUSDT has not paid yet, as storage holds them at `blockNumber`. */
export async function pendingPayouts(client: PublicClient, wins: Wins, blockNumber: bigint): Promise<bigint[]> {
  if (wins.roundIds.length === 0) return [];
  const contracts = wins.roundIds.map((roundId) => ({ ...ISLAND, functionName: "roundOf", args: [roundId] }) as const);
  const answers = (await client.multicall({ contracts, allowFailure: false, blockNumber, batchSize: MULTICALL_BYTES })) as unknown[];
  return wins.roundIds.filter((_, i) => {
    const [stage, winner, , , , , payoutPending] = answers[i] as readonly [number, Address, number, number, bigint, bigint, boolean, number];
    return stage >= 2 && payoutPending && isAddressEqual(winner, wins.player);
  });
}
