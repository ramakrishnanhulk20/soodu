import type { ZamaSDK } from "@zama-fhe/sdk";
import { type Address, type ContractFunctionParameters, type Hex, type PublicClient, isAddressEqual } from "viem";
import { abi as islandAbi, address as ISLAND_ADDRESS } from "../../data/abi/SharedIsland.ts";
import { type BookChain, type RoundChain, type RoundLog, readRound, readRoundBooks } from "./island.ts";
import { type CheckStep, type Checked, PublicDecryptError, encodeWords, kmsAccepts, publicDecrypt } from "./reveal.ts";

/*
 * Checking a finished island round in the browser, for a visitor who never signs in (ARCHITECTURE j9). Every value
 * comes from the chain or from Zama's public decryption, and the rules are read from the contract, so the page
 * keeps no copy of them and nothing comes from this site's server.
 */

export type RoundDig = {
  bookId: number;
  digIndex: number;
  tx: Hex;
  block: bigint;
  /** The round's marker after this dig: 0, or the number of the winning book. */
  marker: Checked<number>;
};

export type BookDig = {
  index: number;
  square: Checked<number>;
  clue: Checked<number>;
  /** SharedIsland.clueOf(treasure, square) on a counted book, UNCOUNTED_CLUE on any other. */
  clueByRule: number;
  /** The marker the round must hold after this dig, from the marker before it and the contract's winning rule. */
  markerByRule: number;
  fair: boolean;
  tx: Hex;
};

export type BookCheck = {
  bookId: number;
  player: Address;
  digs: number;
  published: boolean;
  /** Null unless published. */
  counted: Checked<boolean> | null;
  /** Empty unless published. */
  dug: BookDig[];
  /** Null when the book is not published, so nothing of it is public. */
  fair: boolean | null;
};

export type RoundCheck = {
  chain: RoundChain;
  /** The round's events in chain order, each backed by storage. Null while the round is open. */
  log: RoundLog | null;
  /** Null while the round is open or its treasure is still sealed. */
  treasure: Checked<number> | null;
  /** What the winner was paid. Null while the round is open. */
  pot: Checked<bigint> | null;
  /** Every dig of the round in chain order. Empty while the round is open. */
  digs: RoundDig[];
  /** Where in `digs` the first marker that names a book is, or null. */
  winningDig: number | null;
  /** Whether the public markers name the winner storage holds. Null while the round is open. */
  winnerFair: boolean | null;
  /** Every book of the round, by number. */
  books: BookCheck[];
  /**
   * Null until the treasure is public. True says every public value checked out: the winner, the treasure, the pot
   * and each published book. A book that is not published is not covered, and `books` says which those are.
   */
  fair: boolean | null;
};

/** The round's events did not account for every book and dig storage holds, so no verdict can be given. */
export class IncompleteRoundError extends Error {
  constructor() {
    super("The round's digs could not all be read.");
    this.name = "IncompleteRoundError";
  }
}

const ISLAND = { address: ISLAND_ADDRESS, abi: islandAbi } as const;
/** Cleartext bits one public decryption may carry. The SDK does not split a public request itself. */
const BITS_A_REQUEST = 2_048;
/** How Zama counts each kind of value toward that limit, and the largest value each can hold. */
const KINDS = {
  flag: { bits: 2, max: 1n },
  byte: { bits: 8, max: 255n },
  marker: { bits: 32, max: 2n ** 32n - 1n },
  amount: { bits: 64, max: 2n ** 64n - 1n },
} as const;
const EMPTY_HANDLE = /^0x0{64}$/;
const HANDLE = /^0x[0-9a-fA-F]{64}$/;

type Wanted = { handle: Hex; kind: keyof typeof KINDS };

/** `wanted` in order, cut into as few requests as the bit limit allows. */
function inRequests(wanted: readonly Wanted[]): Wanted[][] {
  const requests: Wanted[][] = [];
  let bits = 0;
  for (const item of wanted) {
    const size = KINDS[item.kind].bits;
    if (requests.length === 0 || bits + size > BITS_A_REQUEST) {
      requests.push([]);
      bits = 0;
    }
    requests.at(-1)!.push(item);
    bits += size;
  }
  return requests;
}

/**
 * Opens every wanted value publicly, in as few relayer requests as the bit limit allows, and asks KMSVerifier
 * about each request with the words this page encodes from the values it goes on to show. A value outside its
 * kind's range is refused before anything is shown. A false or failed KMS answer never throws: it leaves that
 * request's values unverified. Values in `known` are not asked for again, and verified answers are added to it.
 */
async function openAll(
  client: PublicClient,
  sdk: ZamaSDK,
  wanted: readonly Wanted[],
  onStep: ((step: CheckStep) => void) | undefined,
  known: Map<string, Checked<bigint>>,
): Promise<Map<string, Checked<bigint>>> {
  const values = new Map<string, Checked<bigint>>();
  const unique = new Map<string, Wanted>();
  for (const item of wanted) {
    if (!HANDLE.test(item.handle) || EMPTY_HANDLE.test(item.handle)) throw new PublicDecryptError("not a handle");
    const key = item.handle.toLowerCase();
    const seen = unique.get(key);
    if (seen !== undefined && seen.kind !== item.kind) throw new PublicDecryptError("one handle was asked for as two kinds of value");
    const kept = known.get(key);
    if (kept !== undefined) values.set(key, kept);
    else unique.set(key, item);
  }
  const answers = await Promise.all(
    inRequests([...unique.values()]).map(async (request) => {
      const handles = request.map((item) => item.handle);
      const opened = await publicDecrypt(sdk, handles);
      request.forEach((item, i) => {
        const value = opened.values[i]!;
        if (value < 0n || value > KINDS[item.kind].max) throw new PublicDecryptError("the relayer returned a value out of range");
      });
      return { handles, opened };
    }),
  );
  onStep?.("opened");
  await Promise.all(
    answers.map(async ({ handles, opened }) => {
      const verified = await kmsAccepts(client, handles, encodeWords(opened.values), opened.proof);
      handles.forEach((handle, i) => {
        const value = { value: opened.values[i]!, verified };
        values.set(handle.toLowerCase(), value);
        // A handle's value never changes, so a verified one need never be asked for again on this page.
        if (verified) known.set(handle.toLowerCase(), value);
      });
    }),
  );
  onStep?.("signed");
  return values;
}

/**
 * j9: the first marker that is not 0 must name the book that made that very dig and the winning book storage
 * holds, and every later marker must carry the same number. `digs` are in chain order. A finished round with no
 * such marker is never fair.
 */
export function winnerByMarkers(digs: readonly { bookId: number; marker: number }[], winningBook: number): { winningDig: number | null; fair: boolean } {
  const first = digs.findIndex((dig) => dig.marker !== 0);
  if (first < 0) return { winningDig: null, fair: false };
  const named = digs[first]!.marker;
  return { winningDig: first, fair: named === digs[first]!.bookId && named === winningBook && digs.slice(first).every((dig) => dig.marker === named) };
}

function asNumber(checked: Checked<bigint>): Checked<number> {
  return { value: Number(checked.value), verified: checked.verified };
}

/**
 * Everything anyone can check about an island round, from the chain and Zama's public decryption. While the round
 * is open, nothing. Once won: the pot and every dig's marker, opened publicly, and whether the markers name the
 * stored winner. Once the treasure is public: the treasure, from storage when a checked signature stored it and
 * otherwise opened here, and every published book's squares, clues and counted flag, each clue held against
 * SharedIsland.clueOf and each marker against the contract's winning rule. Throws UnknownRoundError,
 * IncompleteRoundError, and PublicDecryptError when the relayer never opens the values or returns values of the
 * wrong shape. `known` is the page's own store of values this function opened and verified before: a check run
 * again after a reveal or a publish then asks Zama only for what is new.
 */
export async function checkRound(
  client: PublicClient,
  sdk: ZamaSDK,
  roundId: bigint,
  onStep?: (step: CheckStep) => void,
  known: Map<string, Checked<bigint>> = new Map(),
): Promise<RoundCheck> {
  const chain = await readRound(client, roundId);
  if (chain.stage === 1) {
    onStep?.("read");
    return { chain, log: null, treasure: null, pot: null, digs: [], winningDig: null, winnerFair: null, books: [], fair: null };
  }
  const { log, books } = await readRoundBooks(client, chain);
  if (!log.complete) throw new IncompleteRoundError();
  onStep?.("read");

  const dug = log.entries.filter((entry) => entry.kind === "dig");
  // A book can only be published once the reveal is asked for, and its rules need the treasure.
  const published: BookChain[] = chain.stage === 2 ? [] : books.filter((book) => book.published);
  const opened = await openAll(
    client,
    sdk,
    [
      { handle: chain.handles.pot, kind: "amount" },
      ...(chain.stage === 3 ? [{ handle: chain.handles.treasure, kind: "byte" } as const] : []),
      ...dug.map((entry) => ({ handle: entry.marker, kind: "marker" }) as const),
      ...published.flatMap((book) => [
        { handle: book.handles.counted, kind: "flag" } as const,
        ...book.handles.squares.map((handle) => ({ handle, kind: "byte" }) as const),
        ...book.handles.clues.map((handle) => ({ handle, kind: "byte" }) as const),
      ]),
    ],
    onStep,
    known,
  );
  const valueOf = (handle: Hex) => opened.get(handle.toLowerCase())!;

  const pot = valueOf(chain.handles.pot);
  const treasure: Checked<number> | null =
    chain.clearTreasure !== null ? { value: chain.clearTreasure, verified: true } : chain.stage === 3 ? asNumber(valueOf(chain.handles.treasure)) : null;
  const digs: RoundDig[] = dug.map((entry) => ({ bookId: entry.bookId, digIndex: entry.digIndex, tx: entry.tx, block: entry.block, marker: asNumber(valueOf(entry.marker)) }));
  const markersVerified = digs.every((dig) => dig.marker.verified);
  const byMarkers = winnerByMarkers(
    digs.map((dig) => ({ bookId: dig.bookId, marker: dig.marker.value })),
    chain.winningBook,
  );
  const winningBook = books.find((book) => book.bookId === chain.winningBook);
  const winnerFair = markersVerified && byMarkers.fair && winningBook !== undefined && chain.winner !== null && isAddressEqual(winningBook.player, chain.winner);

  const shown = published.map((book) => ({
    book,
    counted: valueOf(book.handles.counted),
    squares: book.handles.squares.map((handle) => asNumber(valueOf(handle))),
    clues: book.handles.clues.map((handle) => asNumber(valueOf(handle))),
  }));
  let uncountedClue = 0;
  const cluesByRule = new Map<number, number[]>();
  if (shown.length > 0 && treasure !== null) {
    const counted = shown.filter((row) => row.counted.value === 1n);
    const answers = (await client.multicall({
      contracts: [
        { ...ISLAND, functionName: "UNCOUNTED_CLUE" },
        ...counted.flatMap((row) => row.squares.map((square) => ({ ...ISLAND, functionName: "clueOf", args: [treasure.value, square.value] }))),
      ] as readonly ContractFunctionParameters[],
      allowFailure: false,
      blockNumber: chain.readAt,
    })) as number[];
    uncountedClue = answers[0]!;
    let next = 1;
    for (const row of counted) {
      cluesByRule.set(row.book.bookId, answers.slice(next, next + row.squares.length));
      next += row.squares.length;
    }
  }
  onStep?.("rules");

  const placeOf = new Map(digs.map((dig, at) => [`${dig.bookId}:${dig.digIndex}`, at]));
  const checkedBooks: BookCheck[] = [...books]
    .sort((a, b) => a.bookId - b.bookId)
    .map((book) => {
      const row = shown.find((candidate) => candidate.book.bookId === book.bookId);
      const about = { bookId: book.bookId, player: book.player, digs: book.digs, published: book.published };
      if (row === undefined || treasure === null) return { ...about, counted: null, dug: [], fair: null };
      const counted = row.counted.value === 1n;
      const dugRows: BookDig[] = row.squares.map((square, index) => {
        // The log is complete, so every stored dig has its one place in the round's order.
        const at = placeOf.get(`${book.bookId}:${index}`)!;
        const before = at === 0 ? 0 : digs[at - 1]!.marker.value;
        const clue = row.clues[index]!;
        const clueByRule = counted ? cluesByRule.get(book.bookId)![index]! : uncountedClue;
        // SharedIsland._clueAndMarker: the first counted dig on the treasure takes the marker, and nothing moves it after.
        const markerByRule = before !== 0 ? before : counted && square.value === treasure.value ? book.bookId : 0;
        return { index, square, clue, clueByRule, markerByRule, fair: clue.value === clueByRule && digs[at]!.marker.value === markerByRule, tx: digs[at]!.tx };
      });
      const verified = row.counted.verified && dugRows.every((dig) => dig.square.verified && dig.clue.verified) && treasure.verified && markersVerified;
      return { ...about, counted: { value: counted, verified: row.counted.verified }, dug: dugRows, fair: verified && dugRows.every((dig) => dig.fair) };
    });

  return {
    chain,
    log,
    treasure,
    pot,
    digs,
    winningDig: byMarkers.winningDig,
    winnerFair,
    books: checkedBooks,
    fair: treasure === null ? null : winnerFair && treasure.verified && pot.verified && checkedBooks.every((book) => book.fair !== false),
  };
}
