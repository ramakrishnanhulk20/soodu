import { isEncryptedValueZero } from "@zama-fhe/sdk";
import { type AbiEvent, type Address, type Hex, type TransactionReceipt, BaseError, ContractFunctionRevertedError, getAddress, isAddressEqual } from "viem";
import { abi as kmsVerifierAbi } from "@/data/abi/KMSVerifier";
import {
  type ActionName,
  type GameSession,
  type OnState,
  BundleRevert,
  GameError,
  checkedInput,
  explain,
  isDecodedRevert,
  logHash,
  openPrivately,
  resendOnce,
  openTreasure,
  revertNameOf,
  sendAndLand,
  twoConfirmations,
  waitForBlock,
} from "./actions";
import { CHAIN_ID, CUSDT, ISLAND_ENTRY_FEE, SHARED_ISLAND } from "./contracts";
import { type KeptAnswers, type PublicValues, type SettlePlace, SHOVELS, UNCOUNTED_CLUE, countedFrom, publicValues } from "./island";
import { PublicDecryptError, encodeWords, kmsAccepts } from "./reveal";
import { SendError, decodeRevert, findEvent } from "./send";
import { measure } from "./timing";

/*
 * The island's sends and private reads (ARCHITECTURE j4 to j7 and j10), carried out with the solo game's own send,
 * recheck and decrypt helpers. Nothing here decides anything: islandMachine.ts says what to do, this does it and
 * reports what the chain answered. Every failure comes back as a GameError with one of the fixed lines of j11.
 */

/** The tab's own storage, or null on the server and where the browser blocks it. */
function tabStorage(): KeptAnswers | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * One store of opened public values for the page: the watch and every action read through it (j3). Verified
 * answers are also kept for the tab, so a reload shows the pot again without asking Zama's relayer a second time.
 */
export const opened: PublicValues = publicValues({ storage: tabStorage() });

type IslandStep = "permit" | "open" | "buy" | "count" | "dig" | "settle" | "claim" | "open-round" | "reveal" | "publish";

const SOMETHING_WRONG = "Something went wrong.";
const BUY_WRONG = "Something went wrong buying the book.";
const SETTLE_WRONG = "Something went wrong closing the round.";
const SETTLE_AGAIN = "Closing the round needs another try. Sending it again.";
const POT_WAITING = "This pot is waiting on cUSDT";
const KMS_REFUSED = "Zama's signature did not check out.";
const RELAYER_SLOW = "Zama's relayer is slow right now.";
const PAUSED = "New books are paused for now. Your cUSDT was not spent.";
const NO_ROUND = "No round is open right now.";
const ROUND_OVER = "This round is over. Unused shovels do not carry over.";
const NOT_PLAYER = "Only this book's player can do that.";
const NO_SHOVELS = "All six shovels of this book are used.";
const HANDLE = /^0x[0-9a-fA-F]{64}$/;
const POLL_MS = 2_000;
const READ_TRIES = 3;

/** The step of the solo game whose lines fit when an island step meets an error only Zama or cUSDT can raise. */
const SOLO_STEP: Record<IslandStep, ActionName> = {
  permit: "permit",
  open: "open",
  buy: "start",
  count: "open",
  dig: "dig",
  settle: "load",
  claim: "load",
  "open-round": "load",
  reveal: "reveal",
  publish: "publish",
};

const ISLAND_FIXED: Record<string, string> = {
  NoOpenRound: NO_ROUND,
  DataNotEmpty: BUY_WRONG,
  NotToken: BUY_WRONG,
  OperatorNotAllowed: BUY_WRONG,
  BadPlayer: BUY_WRONG,
  UnknownBook: "There is no book with that number.",
  UnknownRound: "There is no round with that number.",
  NotPlayer: NOT_PLAYER,
  RoundNotOpen: ROUND_OVER,
  NoShovelsLeft: NO_SHOVELS,
  NoSuchDig: SETTLE_WRONG,
  NotWon: SETTLE_WRONG,
  InvalidKMSSignatures: KMS_REFUSED,
  ReentrancyGuardReentrantCall: SOMETHING_WRONG,
  SafeERC20FailedOperation: SOMETHING_WRONG,
};

const KMS_ERRORS = new Set(kmsVerifierAbi.filter((item) => item.type === "error").map((item) => item.name as string));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether a failure is a contract's own refusal, and the error's name when errors.json knows it. */
function revertOf(error: unknown): { reverted: boolean; name: string | undefined } {
  if (error instanceof BundleRevert) return { reverted: true, name: error.errorName };
  if (error instanceof SendError) return { reverted: error.stage === "simulate" && error.reverted, name: error.errorName };
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) return { reverted: true, name: decodeRevert(reverted.raw) };
  }
  return { reverted: false, name: undefined };
}

async function islandPaused(s: GameSession): Promise<boolean | undefined> {
  try {
    return await s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "paused" });
  } catch {
    return undefined;
  }
}

/**
 * Maps any failure of an island step to a GameError with a fixed line (j11). The island's own errors are answered
 * here; an error only Zama's contracts or cUSDT can raise gets the line the solo game gives it (section e).
 */
async function explainIsland(s: GameSession, error: unknown, step: IslandStep): Promise<GameError> {
  if (error instanceof GameError) return error;
  if (error instanceof PublicDecryptError) return new GameError("relayer-slow", RELAYER_SLOW, { cause: error });
  const { reverted, name } = revertOf(error);
  if (!reverted) return explain(s, error, SOLO_STEP[step]);

  if (step === "claim") return new GameError(name ?? "undecoded", POT_WAITING, { cause: error });
  if (name === "PayoutOutOfGas" || name === "PayoutOutOfCompute") return new GameError(name, SETTLE_AGAIN, { retry: "busy", cause: error });
  if (name === undefined && step === "settle") {
    // A settle that ran out of gas before the contract's own check leaves no error to decode. It is sent once more.
    return new GameError("undecoded", SETTLE_AGAIN, { retry: "busy", cause: error });
  }
  if (name === "EnforcedPause") {
    // SharedIsland and Zama's ACL both declare EnforcedPause; only an entry or openRound can meet the island's.
    if ((step === "buy" || step === "open-round") && (await islandPaused(s)) === true) return new GameError(name, PAUSED, { cause: error });
    return new GameError(name, "Zama's network is paused for now.", { cause: error });
  }
  if (name !== undefined) {
    if (KMS_ERRORS.has(name)) return new GameError(name, KMS_REFUSED, { cause: error });
    const fixed = ISLAND_FIXED[name];
    if (fixed !== undefined) return new GameError(name, fixed, { cause: error });
  }
  const general = await explain(s, error, SOLO_STEP[step]);
  // Only a buy and a dig carry an encrypted input, so only they can be sent again with a fresh one.
  if (general.retry === "fresh-input" && step !== "buy" && step !== "dig") {
    return new GameError(general.code, step === "settle" ? SETTLE_WRONG : SOMETHING_WRONG, { cause: error });
  }
  return general;
}

function eventOf(name: string): AbiEvent {
  const found = SHARED_ISLAND.abi.find((item) => item.type === "event" && item.name === name);
  if (found === undefined) throw new Error(`SharedIsland has no ${name} event`);
  return found as AbiEvent;
}

const BOOK_BOUGHT = eventOf("BookBought");
const DUG = eventOf("Dug");
const ROUND_WON = eventOf("RoundWon");
const PAYOUT_CLAIMED = eventOf("PayoutClaimed");
const ROUND_OPENED = eventOf("RoundOpened");
const REVEAL_REQUESTED = eventOf("RevealRequested");
const TREASURE_REVEALED = eventOf("TreasureRevealed");
const BOOK_PUBLISHED = eventOf("BookPublished");
const SECONDS_PER_BLOCK = 12;
const UNVERIFIED = "Unverified: Zama's signatures do not match these values.";

function permitContracts(): Address[] {
  return [SHARED_ISLAND.address, CUSDT.address];
}

/**
 * Signs the decryption permit for the island and cUSDT (j13 rule 8). Run only from a press. The SDK signs only for
 * the contracts no permit covers yet, so a player who holds the solo game's permit signs for the island alone.
 */
export async function grantIslandPermit(s: GameSession): Promise<void> {
  try {
    await measure("island permit signature", () => s.sdk.permits.grantPermit(permitContracts()));
  } catch (error) {
    throw await explainIsland(s, error, "permit");
  }
}

/** True when the player's permits already cover the island and cUSDT. Never prompts. */
export async function hasIslandPermit(s: GameSession): Promise<boolean> {
  try {
    return await s.sdk.permits.hasPermit(permitContracts());
  } catch {
    return false;
  }
}

/** d2 for the island: the player's cUSDT balance at `afterBlock` or later, opened under the island's permit. */
export async function openIslandBalance(s: GameSession, options: { afterBlock?: bigint | null } = {}): Promise<bigint> {
  if (!(await hasIslandPermit(s))) throw new GameError("no-permit", "Balance sealed");
  try {
    const block = await waitForBlock(s.publicClient, options.afterBlock ?? 0n);
    const handle = await s.publicClient.readContract({ ...CUSDT, functionName: "confidentialBalanceOf", args: [s.player], blockNumber: block });
    if (!HANDLE.test(handle)) throw new GameError("bad-handle", SOMETHING_WRONG);
    if (isEncryptedValueZero(handle)) return 0n;
    const balance = await measure("open balance", () => openPrivately(s, handle, CUSDT.address, "Your balance is sealed on chain. Try opening it again."));
    if (balance < 0n) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    return balance;
  } catch (error) {
    throw await explainIsland(s, error, "open");
  }
}

/** A read at a block the RPC has already reported, tried three times: a lagging node errors rather than answer stale. */
async function steady<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt === READ_TRIES || isDecodedRevert(error) || error instanceof GameError) throw error;
      await sleep(POLL_MS);
    }
  }
}

type BookNow = { player: Address; roundId: bigint; digs: number };

async function readBook(s: GameSession, bookId: number, blockNumber: bigint): Promise<BookNow> {
  const [player, roundId, digs] = await steady(() => s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "bookOf", args: [bookId], blockNumber }));
  return { player, roundId, digs };
}

async function readBookHandles(s: GameSession, bookId: number, blockNumber: bigint): Promise<{ squares: readonly Hex[]; clues: readonly Hex[]; markers: readonly Hex[] }> {
  const [, squares, clues, markers] = await steady(() => s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "bookHandlesOf", args: [bookId], blockNumber }));
  return { squares, clues, markers };
}

async function roundStage(s: GameSession, roundId: bigint, blockNumber: bigint): Promise<number> {
  const [stage] = await steady(() => s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "roundOf", args: [roundId], blockNumber }));
  return stage;
}

export type Bought = { roundId: bigint; bookId: number; hash: Hex; block: bigint };

/**
 * j4: buys a book of six shovels in the open round. Before anything is signed, at one block: new books are not
 * paused, a round is open, its marker opens to a verified 0 (a fee sent into a won round only comes back), and the
 * opened balance covers the fee, granting the permit first when the player has none. The fee is encrypted afresh
 * for cUSDT and sent with `confidentialTransferAndCall(SharedIsland, fee, proof, "0x")`. Succeeds only on exactly
 * one `BookBought` from the island for this player, plus the user operation's success flag. A send that never
 * showed a receipt is looked for by a book of this player numbered above the island's count before the send, so a
 * book is never bought twice. Says nothing about whether the book was counted: that is checkCounted.
 */
export async function buyBook(s: GameSession, onState?: OnState, options: { afterBlock?: bigint | null } = {}): Promise<Bought> {
  let booksBefore: number;
  try {
    const blockNumber = await s.publicClient.getBlockNumber({ cacheTime: 0 });
    const [paused, openRoundId, bookCount] = await steady(() =>
      s.publicClient.multicall({
        contracts: [
          { ...SHARED_ISLAND, functionName: "paused" },
          { ...SHARED_ISLAND, functionName: "openRoundId" },
          { ...SHARED_ISLAND, functionName: "bookCount" },
        ],
        allowFailure: false,
        blockNumber,
      }),
    );
    if (paused) throw new GameError("EnforcedPause", PAUSED);
    if (openRoundId === 0n) throw new GameError("NoOpenRound", NO_ROUND);
    const [, marker] = await steady(() => s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "roundHandlesOf", args: [openRoundId], blockNumber }));
    const found = await measure("public read of the marker", () => opened.marker(s.publicClient, s.sdk, marker));
    if (!found.verified) throw new GameError("unverified", "The round could not be checked just now. Try again in a minute.");
    if (found.winningBook !== 0) throw new GameError("round-won", "The treasure is already found. Close the round first.");
    if (!(await hasIslandPermit(s))) await grantIslandPermit(s);
    const balance = await openIslandBalance(s, { afterBlock: options.afterBlock });
    if (balance < ISLAND_ENTRY_FEE) throw new GameError("balance-short", "Your balance is short of the 5 cUSDT fee. Get 100 test cUSDT first.");
    booksBefore = bookCount;
  } catch (error) {
    throw await explainIsland(s, error, "buy");
  }

  return resendOnce(
    (error) => explainIsland(s, error, "buy"),
    onState,
    async () => {
      onState?.("Sealing your entry fee");
      const fee = checkedInput(
        await measure("encrypt the fee (euint64)", () =>
          s.sdk.encrypt({ values: [{ type: "euint64", value: ISLAND_ENTRY_FEE }], contractAddress: CUSDT.address, userAddress: s.player }),
        ),
      );
      onState?.("Buying your book");
      const landed = await sendAndLand(
        s,
        { target: "cUSDT", functionName: "confidentialTransferAndCall", args: [SHARED_ISLAND.address, fee.handle, fee.proof, "0x"] },
        (fromBlock) =>
          logHash(s, {
            address: SHARED_ISLAND.address,
            event: BOOK_BOUGHT,
            args: { player: s.player },
            fromBlock,
            match: (args) => typeof args.bookId === "number" && args.bookId > booksBefore,
          }),
      );
      const event = findEvent(landed.receipt, { contract: SHARED_ISLAND, eventName: "BookBought", where: (args) => isAddressEqual(args.player, s.player) });
      if (event === undefined) throw new GameError("event-missing", BUY_WRONG);
      onState?.(`Book ${event.args.bookId}: six shovels`);
      return { roundId: event.args.roundId, bookId: event.args.bookId, hash: landed.hash, block: landed.receipt.blockNumber };
    },
  );
}

/**
 * j4: whether a book was counted, read in public from the pot on either side of it. Waits two confirmations of the
 * book's block, checks storage still gives the book to this player (a reorganisation can drop it), then opens the
 * two pot handles in one request. True when the pot grew by exactly 4.5 cUSDT, false when it did not move, null
 * when the answer is unverified or fits neither: the book then stays "bought" and its first clue settles it.
 */
export async function checkCounted(s: GameSession, input: { bookId: number; before: Hex; after: Hex; afterBlock?: bigint | null }): Promise<boolean | null> {
  try {
    const latest = await waitForBlock(s.publicClient, (input.afterBlock ?? 0n) + 1n);
    const book = await readBook(s, input.bookId, latest);
    if (!isAddressEqual(book.player, s.player)) throw new GameError("NotPlayer", NOT_PLAYER);
    const [before, after] = await measure("public read of two pots", () => opened.pots(s.publicClient, s.sdk, [input.before, input.after]));
    if (before === undefined || after === undefined || !before.verified || !after.verified) return null;
    return countedFrom(before.value, after.value);
  } catch (error) {
    throw await explainIsland(s, error, "count");
  }
}

export type IslandDug = { digIndex: number; clueHandle: Hex; markerHandle: Hex; squareHandle: Hex; hash: Hex; block: bigint };

/**
 * j5: digs one square with one of the player's books, without opening anything. Before sending, the book must
 * belong to this wallet, have a shovel left and sit in a round that is still open. Every dig encrypts its square
 * afresh for (SharedIsland, player) and is never sent twice (j13 rule 2). Succeeds only on exactly one `Dug` with
 * this book and the dig index read before the send, plus the user operation's success flag. The square is kept in
 * the browser with its input handle. After two confirmations `bookHandlesOf` must still hold the same clue,
 * otherwise a reorganisation dropped the dig and it is dug again once.
 */
export async function digIsland(s: GameSession, input: { bookId: number; square: number }, onState?: OnState): Promise<IslandDug> {
  if (!Number.isInteger(input.square) || input.square < 0 || input.square > 255) throw new GameError("bad-square", SOMETHING_WRONG);
  if (!Number.isInteger(input.bookId) || input.bookId <= 0) throw new GameError("UnknownBook", "There is no book with that number.");

  for (let redug = false; ; redug = true) {
    const dug = await resendOnce((error) => explainIsland(s, error, "dig"), onState, () => digOnce(s, input, onState));
    let settled: boolean;
    try {
      onState?.("Waiting for the dig to settle");
      const latest = await twoConfirmations(s.publicClient, dug.receipt);
      const handles = await readBookHandles(s, input.bookId, latest);
      settled = handles.clues[dug.digIndex]?.toLowerCase() === dug.clueHandle.toLowerCase();
      // Dig again only when the chain no longer counts this dig; otherwise a second dig would spend a shovel.
      if (!settled && (redug || (await readBook(s, input.bookId, latest)).digs > dug.digIndex)) throw new GameError("reorg", SOMETHING_WRONG);
    } catch (error) {
      throw await explainIsland(s, error, "dig");
    }
    if (!settled) continue;
    return { digIndex: dug.digIndex, clueHandle: dug.clueHandle, markerHandle: dug.markerHandle, squareHandle: dug.squareHandle, hash: dug.hash, block: dug.receipt.blockNumber };
  }
}

async function digOnce(
  s: GameSession,
  input: { bookId: number; square: number },
  onState: OnState | undefined,
): Promise<{ digIndex: number; clueHandle: Hex; markerHandle: Hex; squareHandle: Hex; hash: Hex; receipt: TransactionReceipt }> {
  const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
  const book = await readBook(s, input.bookId, latest);
  if (!isAddressEqual(book.player, s.player)) throw new GameError("NotPlayer", NOT_PLAYER);
  if (book.digs >= SHOVELS) throw new GameError("NoShovelsLeft", NO_SHOVELS);
  if ((await roundStage(s, book.roundId, latest)) !== 1) throw new GameError("RoundNotOpen", ROUND_OVER);
  const digIndex = book.digs;

  onState?.("Sealing your square");
  const sealed = checkedInput(
    await measure("encrypt the square (euint8)", () =>
      s.sdk.encrypt({ values: [{ type: "euint8", value: BigInt(input.square) }], contractAddress: SHARED_ISLAND.address, userAddress: s.player }),
    ),
  );
  onState?.("Digging");
  const landed = await sendAndLand(s, { target: "SharedIsland", functionName: "dig", args: [input.bookId, sealed.handle, sealed.proof] }, (fromBlock) =>
    logHash(s, { address: SHARED_ISLAND.address, event: DUG, args: { bookId: input.bookId }, fromBlock, match: (args) => args.digIndex === digIndex }),
  );
  const event = findEvent(landed.receipt, {
    contract: SHARED_ISLAND,
    eventName: "Dug",
    where: (args) => args.bookId === input.bookId && args.digIndex === digIndex,
  });
  if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
  keepIslandSquare({ player: s.player, bookId: input.bookId, digIndex, square: input.square, handle: sealed.handle });
  return { digIndex, clueHandle: event.args.clue, markerHandle: event.args.marker, squareHandle: sealed.handle, hash: landed.hash, receipt: landed.receipt };
}

/**
 * Opens one dig's clue with the bounded retry for a fresh handle: 0 to 5, or 7 on a book that was not counted.
 * Callers open it only after digIsland returned, which is after two confirmations (j13 rule 3).
 */
export async function openIslandClue(s: GameSession, clueHandle: Hex): Promise<number> {
  if (!(await hasIslandPermit(s))) throw new GameError("no-permit", "Your clue is sealed on chain. Try opening it again.");
  try {
    const value = await measure("open the clue", () => openPrivately(s, clueHandle, SHARED_ISLAND.address, "Your clue is sealed on chain. Try opening it again."));
    const clue = Number(value);
    if (!((clue >= 0 && clue <= 5) || clue === UNCOUNTED_CLUE)) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    return clue;
  } catch (error) {
    throw await explainIsland(s, error, "open");
  }
}

/**
 * j5: the round's marker as it stood after one dig, opened in public, alone in its request and checked with
 * KMSVerifier: 0 while the treasure is buried, else the winning book. An unverified answer throws, because the
 * machine sells, digs and settles on this number. The proof is the one a settle of this very place carries.
 */
export async function readMarker(s: GameSession, markerHandle: Hex): Promise<{ winningBook: number; proof: Hex }> {
  try {
    const found = await measure("public read of the marker", () => opened.marker(s.publicClient, s.sdk, markerHandle));
    if (!found.verified) throw new GameError("unverified", KMS_REFUSED);
    return { winningBook: found.winningBook, proof: found.proof };
  } catch (error) {
    throw await explainIsland(s, error, "open");
  }
}

export type Settled =
  | { elsewhere: false; roundId: bigint; winningBook: number; winner: Address; deferred: boolean; payoutHandle: Hex | null; hash: Hex; block: bigint }
  /** Someone closed the round first; nothing was sent, or the send met RoundNotOpen. */
  | { elsewhere: true; roundId: bigint };

function payoutTransfer(receipt: TransactionReceipt, winner: Address): Hex | undefined {
  return findEvent(receipt, {
    contract: CUSDT,
    eventName: "ConfidentialTransfer",
    where: (args) => isAddressEqual(args.from, SHARED_ISLAND.address) && isAddressEqual(args.to, winner),
  })?.args.amount;
}

/**
 * j6: closes a found round with `SharedIsland.settle(bookId, digIndex, winningBook, proof)`, alone in its send.
 * `place` is a dig whose stored marker opens above 0. With no `known` value the marker is opened here, alone in its
 * request. Before anything is signed: storage must still hold that marker at that place, the round must be open,
 * and KMSVerifier must accept the book and proof for the handle. Succeeds only on `RoundWon` for this round plus
 * the user operation's success flag. RoundNotOpen means someone settled first, which is `elsewhere`, not a failure.
 * PayoutOutOfGas and PayoutOutOfCompute come back with `retry` set; the machine sends the one resend. For the
 * winner, the pot's transfer from the island is in the same receipt and its amount handle is returned to open.
 */
export async function settleRound(s: GameSession, place: SettlePlace, known: { winningBook: number; proof: Hex } | null): Promise<Settled> {
  try {
    const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
    if ((await roundStage(s, place.roundId, latest)) !== 1) return { elsewhere: true, roundId: place.roundId };
    const stored = (await readBookHandles(s, place.bookId, latest)).markers[place.digIndex];
    if (stored === undefined || stored.toLowerCase() !== place.marker.toLowerCase()) throw new GameError("stale-place", SETTLE_WRONG);
    const found = known ?? (await readMarker(s, place.marker));
    if (found.winningBook <= 0) throw new GameError("NotWon", SETTLE_WRONG);
    if (!(await kmsAccepts(s.publicClient, [place.marker], encodeWords([found.winningBook]), found.proof))) throw new GameError("unverified", KMS_REFUSED);

    const landed = await sendAndLand(
      s,
      { target: "SharedIsland", functionName: "settle", args: [place.bookId, place.digIndex, found.winningBook, found.proof] },
      (fromBlock) => logHash(s, { address: SHARED_ISLAND.address, event: ROUND_WON, args: { roundId: place.roundId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SHARED_ISLAND, eventName: "RoundWon", where: (args) => args.roundId === place.roundId });
    if (event === undefined) throw new GameError("event-missing", SETTLE_WRONG);
    const { winningBook, winner, payoutDeferred } = event.args;
    return {
      elsewhere: false,
      roundId: place.roundId,
      winningBook,
      winner,
      deferred: payoutDeferred,
      payoutHandle: payoutDeferred ? null : (payoutTransfer(landed.receipt, winner) ?? null),
      hash: landed.hash,
      block: landed.receipt.blockNumber,
    };
  } catch (error) {
    if (revertNameOf(error) === "RoundNotOpen") return { elsewhere: true, roundId: place.roundId };
    throw await explainIsland(s, error, "settle");
  }
}

/**
 * j7: pays out a pot that waited, with `SharedIsland.claimPayout(roundId)`, which anyone may send. Succeeds on
 * `PayoutClaimed` for this round plus the user operation's success flag. NoPayoutPending means it was paid
 * already, which counts as done. Any other refusal leaves the pot waiting for the next visit.
 */
export async function claimPot(s: GameSession, roundId: bigint): Promise<{ payoutHandle: Hex | null; hash: Hex | null; block: bigint | null }> {
  try {
    const landed = await sendAndLand(s, { target: "SharedIsland", functionName: "claimPayout", args: [roundId] }, (fromBlock) =>
      logHash(s, { address: SHARED_ISLAND.address, event: PAYOUT_CLAIMED, args: { roundId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SHARED_ISLAND, eventName: "PayoutClaimed", where: (args) => args.roundId === roundId });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    return { payoutHandle: payoutTransfer(landed.receipt, s.player) ?? null, hash: landed.hash, block: landed.receipt.blockNumber };
  } catch (error) {
    if (revertNameOf(error) === "NoPayoutPending") return { payoutHandle: null, hash: null, block: null };
    throw await explainIsland(s, error, "claim");
  }
}

/** j7: opens the pot that moved to the winner, after two confirmations of its transaction (j13 rule 3). */
export async function openIslandPayout(s: GameSession, payoutHandle: Hex, afterBlock: bigint): Promise<bigint> {
  if (!(await hasIslandPermit(s))) throw new GameError("no-permit", "Your payout is sealed on chain. Try opening it again.");
  try {
    await waitForBlock(s.publicClient, afterBlock + 1n);
    const payout = await measure("open the payout", () => openPrivately(s, payoutHandle, CUSDT.address, "Your payout is sealed on chain. Try opening it again."));
    if (payout < 0n) throw new GameError("bad-clear-value", SOMETHING_WRONG);
    return payout;
  } catch (error) {
    throw await explainIsland(s, error, "open");
  }
}

/**
 * j10: opens a round with `SharedIsland.openRound()`, which anyone may send when none is open and new rounds are
 * not paused. Succeeds on `RoundOpened` plus the user operation's success flag. RoundAlreadyOpen means someone did
 * it first, which counts as done.
 */
export async function openNewRound(s: GameSession): Promise<{ hash: Hex | null }> {
  try {
    const landed = await sendAndLand(s, { target: "SharedIsland", functionName: "openRound", args: [] }, (fromBlock) =>
      logHash(s, { address: SHARED_ISLAND.address, event: ROUND_OPENED, args: {}, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SHARED_ISLAND, eventName: "RoundOpened", where: () => true });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    return { hash: landed.hash };
  } catch (error) {
    if (revertNameOf(error) === "RoundAlreadyOpen") return { hash: null };
    throw await explainIsland(s, error, "open-round");
  }
}

async function roundNow(s: GameSession, roundId: bigint, blockNumber: bigint): Promise<{ stage: number; settleBlock: bigint }> {
  const [stage, , , , , settleBlock] = await steady(() => s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "roundOf", args: [roundId], blockNumber }));
  return { stage, settleBlock };
}

async function treasureOf(s: GameSession, roundId: bigint, blockNumber: bigint): Promise<Hex> {
  const [treasure] = await steady(() => s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "roundHandlesOf", args: [roundId], blockNumber }));
  return treasure;
}

/**
 * j8: asks for a finished round's treasure to be made public with `SharedIsland.requestReveal(roundId)`, which
 * anyone may send once the reveal delay has passed since the settle. Succeeds only on `RevealRequested` for this
 * round, carrying the treasure handle storage holds, plus the user operation's success flag. NotSettled with the
 * stage at 3 or 4 means someone asked already: the stored handle comes back with no hash. RevealTooEarly becomes
 * "too-early" with the opening block.
 */
export async function requestRoundReveal(s: GameSession, roundId: bigint): Promise<{ treasureHandle: Hex; hash: Hex | null }> {
  if (roundId <= 0n) throw new GameError("UnknownRound", "There is no round with that number.");
  try {
    const landed = await sendAndLand(s, { target: "SharedIsland", functionName: "requestReveal", args: [roundId] }, (fromBlock) =>
      logHash(s, { address: SHARED_ISLAND.address, event: REVEAL_REQUESTED, args: { roundId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SHARED_ISLAND, eventName: "RevealRequested", where: (args) => args.roundId === roundId });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    const treasure = await treasureOf(s, roundId, landed.receipt.blockNumber);
    if (treasure.toLowerCase() !== event.args.treasure.toLowerCase()) throw new GameError("event-missing", SOMETHING_WRONG);
    return { treasureHandle: treasure, hash: landed.hash };
  } catch (error) {
    try {
      const name = revertNameOf(error);
      if (name !== "NotSettled" && name !== "RevealTooEarly") throw error;
      const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
      const round = await roundNow(s, roundId, latest);
      if (name === "NotSettled") {
        if (round.stage !== 3 && round.stage !== 4) throw new GameError("NotSettled", "This round is not settled yet.");
        return { treasureHandle: await treasureOf(s, roundId, latest), hash: null };
      }
      const target = round.settleBlock + (await s.publicClient.readContract({ ...SHARED_ISLAND, functionName: "revealDelay", blockNumber: latest }));
      const minutes = Math.max(1, Math.ceil((Number(target - latest) * SECONDS_PER_BLOCK) / 60));
      throw new GameError("too-early", `The treasure opens at block ${target}, in about ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`);
    } catch (inner) {
      throw await explainIsland(s, inner, "reveal");
    }
  }
}

/** j8: opens a round's treasure once the island has made it public, checked with KMSVerifier, exactly as d9 does for a hunt. */
export const openRoundTreasure = openTreasure;

/**
 * j8: stores the treasure on chain with `SharedIsland.confirmReveal(roundId, square, proof)`, which anyone may send.
 * Before anything is signed, KMSVerifier must accept this square and proof for the treasure handle storage holds;
 * otherwise nothing is sent and it throws "unverified". Succeeds only on `TreasureRevealed` for this round and
 * square plus the user operation's success flag. NotRevealRequested with the stage at 4 means someone confirmed
 * first: done, with no hash.
 */
export async function confirmRoundReveal(s: GameSession, roundId: bigint, square: number, proof: Hex): Promise<{ hash: Hex | null }> {
  if (roundId <= 0n) throw new GameError("UnknownRound", "There is no round with that number.");
  if (!Number.isInteger(square) || square < 0 || square > 255) throw new GameError("bad-square", SOMETHING_WRONG);
  try {
    const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
    const treasure = await treasureOf(s, roundId, latest);
    if (!(await kmsAccepts(s.publicClient, [treasure], encodeWords([square]), proof))) throw new GameError("unverified", UNVERIFIED);
    const landed = await sendAndLand(s, { target: "SharedIsland", functionName: "confirmReveal", args: [roundId, square, proof] }, (fromBlock) =>
      logHash(s, { address: SHARED_ISLAND.address, event: TREASURE_REVEALED, args: { roundId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, {
      contract: SHARED_ISLAND,
      eventName: "TreasureRevealed",
      where: (args) => args.roundId === roundId && args.square === square,
    });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    return { hash: landed.hash };
  } catch (error) {
    try {
      if (revertNameOf(error) !== "NotRevealRequested") throw error;
      const round = await roundNow(s, roundId, await s.publicClient.getBlockNumber({ cacheTime: 0 }));
      if (round.stage === 4) return { hash: null };
      throw new GameError("NotRevealRequested", SOMETHING_WRONG);
    } catch (inner) {
      throw await explainIsland(s, inner, "reveal");
    }
  }
}

/**
 * j8: the book's player makes every dug square and clue of the book and its counted flag decryptable by anyone with
 * `SharedIsland.publish(bookId)`, once the book's round is at stage 3 or 4. It cannot be undone. Succeeds only on
 * `BookPublished` for this book plus the user operation's success flag. AlreadyPublished counts as done, with no
 * hash.
 */
export async function publishBook(s: GameSession, bookId: number): Promise<{ hash: Hex | null }> {
  if (!Number.isInteger(bookId) || bookId <= 0) throw new GameError("UnknownBook", "There is no book with that number.");
  try {
    const landed = await sendAndLand(s, { target: "SharedIsland", functionName: "publish", args: [bookId] }, (fromBlock) =>
      logHash(s, { address: SHARED_ISLAND.address, event: BOOK_PUBLISHED, args: { bookId }, fromBlock }),
    );
    const event = findEvent(landed.receipt, { contract: SHARED_ISLAND, eventName: "BookPublished", where: (args) => args.bookId === bookId });
    if (event === undefined) throw new GameError("event-missing", SOMETHING_WRONG);
    return { hash: landed.hash };
  } catch (error) {
    const name = revertNameOf(error);
    if (name === "AlreadyPublished") return { hash: null };
    if (name === "NotRevealed") throw new GameError(name, "You can publish once the round's treasure is being revealed.");
    throw await explainIsland(s, error, "publish");
  }
}

/*
 * j5's square store. Only the island can open a dug square, so the browser keeps each one, keyed by chain, island,
 * player, book and dig index, with the input handle it was sent as. Zama stores that very handle, so a kept square
 * is trusted only while it equals bookHandlesOf(bookId).squares[digIndex] (threat model C8.6).
 */
const SQUARE_KEY_PREFIX = "soodu:island-square";

function squareKey(player: Address, bookId: number, digIndex: number): string {
  return [SQUARE_KEY_PREFIX, CHAIN_ID, getAddress(SHARED_ISLAND.address), getAddress(player), bookId, digIndex].join(":");
}

export function keepIslandSquare(input: { player: Address; bookId: number; digIndex: number; square: number; handle: Hex }): void {
  try {
    localStorage.setItem(squareKey(input.player, input.bookId, input.digIndex), JSON.stringify({ square: input.square, handle: input.handle }));
  } catch {
    // Storage can be full or blocked; the dig stands on chain and the clue shows by dig number instead.
  }
}

/** The kept square for a dig, or undefined when there is none or its handle no longer matches the chain's. */
export function keptIslandSquare(input: { player: Address; bookId: number; digIndex: number; handleOnChain: Hex }): number | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(squareKey(input.player, input.bookId, input.digIndex));
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const { square, handle } = (kept ?? {}) as { square?: unknown; handle?: unknown };
  if (typeof square !== "number" || !Number.isInteger(square) || square < 0 || square > 255) return undefined;
  if (typeof handle !== "string" || !HANDLE.test(handle)) return undefined;
  return handle.toLowerCase() === input.handleOnChain.toLowerCase() ? square : undefined;
}

/*
 * Whether a book was counted, once this page has checked it in public. Kept per chain, island, player and book with
 * the pot handle the answer was read from, and trusted only while the round's log still shows that handle for the
 * book, so a reload does not ask the relayer again. The book's first clue says the same thing and wins over this.
 */
const COUNTED_KEY_PREFIX = "soodu:island-counted";

function countedKey(player: Address, bookId: number): string {
  return [COUNTED_KEY_PREFIX, CHAIN_ID, getAddress(SHARED_ISLAND.address), getAddress(player), bookId].join(":");
}

export function keepCounted(input: { player: Address; bookId: number; pot: Hex; counted: boolean }): void {
  try {
    localStorage.setItem(countedKey(input.player, input.bookId), JSON.stringify({ counted: input.counted, pot: input.pot }));
  } catch {
    // Without storage a reload checks the pot again.
  }
}

export function keptCounted(input: { player: Address; bookId: number; potOnChain: Hex }): boolean | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(countedKey(input.player, input.bookId));
  } catch {
    return null;
  }
  if (raw === null) return null;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return null;
  }
  const { counted, pot } = (kept ?? {}) as { counted?: unknown; pot?: unknown };
  if (typeof counted !== "boolean" || typeof pot !== "string" || !HANDLE.test(pot)) return null;
  return pot.toLowerCase() === input.potOnChain.toLowerCase() ? counted : null;
}
