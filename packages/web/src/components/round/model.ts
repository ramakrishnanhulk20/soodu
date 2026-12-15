import type { PublishCopy } from "@/components/check/ActionsPanel";
import { type DetailPart, ETHERSCAN, type LedgerRow, type LedgerView, type RowStatus, SUBLINE, minutesFor, shortAddress } from "@/components/check/model";
import { CLUE_WORDS } from "@/components/play/copy";
import { squareName } from "@/components/play/squareName";
import type { BookCheck, BookDig, RoundCheck } from "@/lib/game/islandCheck";
import { formatCusdt } from "@/lib/game/machine";
import type { CheckStep } from "@/lib/game/reveal";
import { roundVerdict, sealedBooks } from "@/lib/game/roundVerdict";
import type { HeroHunt } from "@/lib/replays";
import { buildPlan, type HuntPlan } from "@/lib/timeline";

export type RoundFailure = "unknown-round" | "incomplete" | "relayer" | "network";

/** Everything the screen knows about one round's check, whether it is live or a saved one played back. */
export interface RoundRun {
  /** The round the visitor asked for. Null when the input was not a round number. */
  roundId: bigint | null;
  /** The last finished check. It stays while a newer one runs, after a reveal or a publish. */
  check: RoundCheck | null;
  /** A check is running. With an older check on screen, its step rows run again and no verdict is shown. */
  checking: boolean;
  /** The steps of the running check that have finished, in order. */
  steps: CheckStep[];
  /** Milliseconds from the start of the run to each step. Only a live run that was watched from its start has them. */
  at: Partial<Record<CheckStep, number>>;
  failure: RoundFailure | null;
}

export const UNKNOWN_ROUND_LINE = "There is no round with that number.";
const UNVERIFIED = "Zama's KMSVerifier did not confirm these values, so none of them count.";
const NOT_COUNTED = "no clue (not counted)";

/** The route with no round number in its address: nothing is wrong, so it asks for one. */
export const BLANK_ROUND_VIEW: LedgerView = {
  title: { text: "Check a round.", verdict: false },
  subline: SUBLINE,
  rows: [],
  notice: null,
  settled: false,
  unknown: false,
  hint: "Type a round number to check it.",
};

/** A reveal is due or under way, or the round is revealed and a book is not yet published: someone may have a button to press. */
export function needsRoundActions(check: RoundCheck): boolean {
  const chain = check.chain;
  if (chain.stage === 3) return true;
  if (chain.stage === 4) return check.books.some((book) => !book.published);
  return chain.stage === 2 && chain.revealAt !== null && chain.readAt >= chain.revealAt;
}

/** The publish panel's words on a round's page, where a player publishes one book. */
export function publishCopyOf(bookId: number): PublishCopy {
  return {
    title: `Publish book ${bookId}`,
    body: "This makes every square this book dug, every clue and whether its fee was counted public, so anyone can check them. It cannot be undone.",
    button: `Publish book ${bookId}`,
  };
}

/** One dig of a published book, at its place in the round's own order. */
type PublicDig = { book: BookCheck; dig: BookDig; place: number; counted: boolean };

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function clueWord(clue: number): string {
  return clue >= 0 && clue <= 5 ? CLUE_WORDS[clue] : NOT_COUNTED;
}

/** A step this page already held the answer to takes no time, and shows none. */
function seconds(from: number | undefined, to: number | undefined): number | null {
  if (from === undefined || to === undefined) return null;
  const took = Math.max(0, to - from) / 1000;
  return took < 0.05 ? null : took;
}

function listOf(ids: number[]): string {
  if (ids.length === 1) return `Book ${ids[0]}`;
  return `Books ${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`;
}

/** Every dig of every published book, in the order the chain holds them. */
export function publicDigs(check: RoundCheck): PublicDig[] {
  const placeOf = new Map(check.digs.map((dig, at) => [`${dig.bookId}:${dig.digIndex}`, at]));
  return check.books
    .flatMap((book) => book.dug.map((dig) => ({ book, dig, place: placeOf.get(`${book.bookId}:${dig.index}`) ?? 0, counted: book.counted?.value === true })))
    .sort((a, b) => a.place - b.place);
}

/** The digs the island plays back: a book that was not counted reads nothing on every dig, so its digs are not heat. */
function replayDigs(check: RoundCheck): PublicDig[] {
  return publicDigs(check).filter((entry) => entry.counted);
}

function treasureKnown(check: RoundCheck): boolean {
  return check.treasure !== null && check.treasure.verified;
}

/** A round whose treasure is public and that has counted, published digs is replayed on the island, dig by dig. */
export function isRoundReplay(check: RoundCheck): boolean {
  return treasureKnown(check) && replayDigs(check).length > 0;
}

export function isRoundSettled(run: RoundRun, landed: number): boolean {
  const check = run.check;
  if (check === null || run.checking) return false;
  return isRoundReplay(check) ? landed >= replayDigs(check).length : true;
}

function allVerified(check: RoundCheck): boolean {
  return (
    check.pot?.verified === true &&
    check.digs.every((dig) => dig.marker.verified) &&
    (check.treasure === null || check.treasure.verified) &&
    check.books.every((book) => book.counted === null || (book.counted.verified && book.dug.every((dig) => dig.square.verified && dig.clue.verified)))
  );
}

function openedCount(check: RoundCheck): number {
  const books = check.books.reduce((sum, book) => sum + (book.published && book.counted !== null ? 1 + 2 * book.dug.length : 0), 0);
  return 1 + (check.chain.stage === 3 ? 1 : 0) + check.digs.length + books;
}

function noticeOf(run: RoundRun, settled: boolean): LedgerView["notice"] {
  if (run.failure === "relayer") return { kind: "relayer", text: "Zama's relayer did not open the values. Try again in a minute." };
  if (run.failure === "network") return { kind: "network", text: "Sepolia did not answer. Try again." };
  if (run.failure === "incomplete") return { kind: "network", text: "The round could not be read in full. Try again." };
  const check = run.check;
  if (check === null || run.checking) return null;
  const chain = check.chain;
  if (chain.stage === 2 && chain.revealAt !== null) {
    const blocks = chain.revealAt - chain.readAt;
    if (blocks <= 0n) return { kind: "stage2", text: "The treasure can be revealed now. Anyone may do it." };
    return { kind: "stage2", text: `The treasure can be revealed in ${blocks} blocks, about ${minutesFor(Number(blocks))} minutes.` };
  }
  if (!settled) return null;
  const verdict = roundVerdict(check).kind;
  if (verdict === "winner-sealed") {
    return {
      kind: "unpublished",
      text: `Book ${chain.winningBook}'s player has not published it. The winner, the pot and the treasure are checked. Where the winning book dug stays sealed unless its player publishes it.`,
    };
  }
  if (verdict !== "fair") return null;
  const sealed = sealedBooks(check);
  const rest = sealed.length === 0 ? "" : ` ${listOf(sealed)} ${sealed.length === 1 ? "is" : "are"} not published, so this check does not cover ${sealed.length === 1 ? "it" : "them"}.`;
  return { kind: "fair", text: `The winning dig was on the revealed treasure, and every published clue matches the contract's rule.${rest}` };
}

function bookRow(book: BookCheck, stage: number, shown: Set<string>): LedgerRow {
  const who: DetailPart[] = ["Player ", { href: `${ETHERSCAN}/address/${book.player}`, text: shortAddress(book.player) }];
  let status: RowStatus = "waiting";
  let words = stage !== 2 ? "The player has not published this book." : book.digs === 0 ? "It never dug." : "Its squares and clues are sealed.";
  if (book.published && book.counted !== null) {
    const landed = book.dug.every((dig) => shown.has(`${book.bookId}:${dig.index}`));
    status = !landed ? "running" : book.fair === true ? "checked" : "failed";
    if (!book.counted.verified) words = UNVERIFIED;
    else if (book.digs === 0) words = book.counted.value ? "Published. Its fee was counted in the pot, and it never dug." : "Published. Its fee was not counted, and it never dug.";
    else words = book.counted.value ? "Published. Its fee was counted in the pot." : "Published. Its fee was not counted, so every clue must read nothing.";
  }
  return { key: `book-${book.bookId}`, kind: "step", status, title: `Book ${book.bookId} · ${plural(book.digs, "dig")}`, detail: [...who, ` · ${words}`], seconds: null, tx: null };
}

function digRow(entry: PublicDig): LedgerRow {
  const { book, dig, counted } = entry;
  const word = counted ? clueWord(dig.clue.value) : dig.clue.value === dig.clueByRule ? NOT_COUNTED : `clue ${dig.clue.value}`;
  const byRule = counted ? clueWord(dig.clueByRule) : NOT_COUNTED;
  // A dig can fail on its clue or on the round's marker after it. The line says which.
  const detail = dig.clue.value === dig.clueByRule && !dig.fair ? "The round's marker after this dig is not what the contract's rule gives." : `The contract's own rule says ${byRule}`;
  return {
    key: `dig-${book.bookId}-${dig.index}`,
    kind: "dig",
    status: dig.fair ? "checked" : "failed",
    title: `Book ${book.bookId} · dig ${dig.index + 1} · ${squareName(dig.square.value)} · ${word}`,
    detail: [detail],
    seconds: null,
    tx: dig.tx,
  };
}

/** The ledger as the screen draws it, worked out from the run alone so no row can tick ahead of its event. */
export function roundLedgerOf(run: RoundRun, landed: number): LedgerView {
  if (run.failure === "unknown-round" || run.roundId === null) {
    return { title: { text: "No such round.", verdict: false }, subline: UNKNOWN_ROUND_LINE, rows: [], notice: null, settled: false, unknown: true, hint: null };
  }
  const id = run.roundId;
  const check = run.check;
  const stage = check?.chain.stage ?? null;
  const failed = run.failure !== null;
  const settled = isRoundSettled(run, landed);

  // A check that runs again, after a reveal or a publish, shows its steps running again over the last check's rows.
  const done = (step: CheckStep) => (run.checking ? run.steps.includes(step) : check !== null || run.steps.includes(step));
  const readTicked = done("read");
  const beyondOpen = check === null || check.chain.stage >= 2;
  const openedTicked = beyondOpen && done("opened");
  const signedTicked = beyondOpen && done("signed");
  const verified = check !== null && allVerified(check);

  let failureTaken = false;
  const statusOf = (ticked: boolean, bad: boolean, active: boolean): RowStatus => {
    if (ticked) return bad ? "failed" : "checked";
    if (!active) return "waiting";
    if (failed) {
      if (failureTaken) return "waiting";
      failureTaken = true;
      return "failed";
    }
    return "running";
  };

  const rows: LedgerRow[] = [];
  rows.push({
    key: "read",
    kind: "step",
    status: statusOf(readTicked, false, true),
    title: "Read the round from Sepolia",
    detail:
      check === null
        ? []
        : ["Block ", { href: `${ETHERSCAN}/block/${check.chain.readAt}`, text: String(check.chain.readAt) }, ` · ${plural(check.chain.books, "book")}${stage === 1 ? "" : ` · ${plural(check.digs.length, "dig")}`}`],
    seconds: seconds(0, run.at.read),
    tx: null,
  });

  if (stage === 1) {
    return {
      title: { text: "Still being played.", verdict: false },
      subline: SUBLINE,
      rows,
      notice: noticeOf(run, settled),
      settled,
      unknown: false,
      hint: "A round is checked once someone has found its treasure.",
    };
  }

  rows.push({
    key: "opened",
    kind: "step",
    status: statusOf(openedTicked, false, readTicked),
    title: "Opened every public value in your browser",
    detail: check === null ? [] : [`${plural(openedCount(check), "value")} from Zama's public decryption`],
    seconds: seconds(run.at.read, run.at.opened),
    tx: null,
  });
  rows.push({
    key: "signed",
    kind: "step",
    status: statusOf(signedTicked && check !== null, !verified, openedTicked),
    title: "Signed by Zama's key holders",
    detail: check === null ? [] : [verified ? "Zama's KMSVerifier said yes to exactly these values." : UNVERIFIED],
    seconds: seconds(run.at.opened, run.at.signed),
    tx: null,
  });

  if (check !== null && stage !== null) {
    const chain = check.chain;
    const markersVerified = check.digs.every((dig) => dig.marker.verified);
    let winnerDetail: DetailPart[] = [UNVERIFIED];
    if (markersVerified && check.winnerFair === true && chain.winner !== null) {
      winnerDetail = [
        `Book ${chain.winningBook} · player `,
        { href: `${ETHERSCAN}/address/${chain.winner}`, text: shortAddress(chain.winner) },
        ` · Its own dig turned the round's public marker from 0 to ${chain.winningBook}, and no later dig moved it.`,
      ];
    } else if (markersVerified) {
      winnerDetail = ["The round's public markers do not name the winner the contract paid."];
    }
    rows.push({ key: "winner", kind: "step", status: check.winnerFair === true ? "checked" : "failed", title: "Winner", detail: winnerDetail, seconds: null, tx: null });

    const pot = check.pot;
    const potWords = pot === null || !pot.verified ? UNVERIFIED : chain.payoutPending ? `${formatCusdt(pot.value)} cUSDT, waiting for the winner to claim it.` : `${formatCusdt(pot.value)} cUSDT paid to the winner.`;
    rows.push({ key: "pot", kind: "step", status: pot !== null && pot.verified ? "checked" : "failed", title: "Pot", detail: [potWords], seconds: null, tx: null });

    const treasure = check.treasure;
    let treasureStatus: RowStatus = "waiting";
    const waited = chain.revealAt !== null && chain.readAt >= chain.revealAt;
    let treasureDetail: DetailPart[] = [waited ? "It stays sealed until someone reveals it." : "It can be revealed once the reveal delay has passed."];
    if (treasure !== null) {
      treasureStatus = treasure.verified ? "checked" : "failed";
      if (!treasure.verified) treasureDetail = [UNVERIFIED];
      else if (stage === 4) treasureDetail = [`${squareName(treasure.value)}, stored by the game only after its own check of their signatures`];
      else treasureDetail = [`${squareName(treasure.value)}, opened in your browser and checked with Zama's KMSVerifier`];
    }
    rows.push({
      key: "treasure",
      kind: "step",
      status: treasureStatus,
      title: treasure === null ? "Treasure still sealed" : "Treasure revealed by Zama's key holders",
      detail: treasureDetail,
      seconds: null,
      tx: null,
    });

    // A counted dig shows once the island has played it. A dig of a book that was not counted is not played, so
    // it shows with the counted digs before it.
    const all = publicDigs(check);
    const replay = isRoundReplay(check);
    let played = 0;
    const visible = all.filter((entry) => {
      if (entry.counted) played += 1;
      return !replay || played <= landed;
    });
    const shown = new Set(visible.map((entry) => `${entry.book.bookId}:${entry.dig.index}`));
    for (const book of check.books) rows.push(bookRow(book, stage, shown));
    for (const entry of visible) rows.push(digRow(entry));
  }

  let title = { text: `Checking round #${id}`, verdict: false };
  if (check !== null && settled) {
    const verdict = roundVerdict(check);
    if (verdict.kind === "won") title = verdict.sound ? { text: `Book ${check.chain.winningBook} won.`, verdict: false } : { text: "Not fair.", verdict: true };
    else if (verdict.kind === "fair") title = { text: "Fair.", verdict: true };
    else if (verdict.kind === "not-fair") title = { text: "Not fair.", verdict: true };
    // "Fair" is said only when the winning dig itself is public. Until then the page names the treasure.
    else if (verdict.kind === "winner-sealed" && check.treasure !== null) title = { text: `Treasure: ${squareName(check.treasure.value)}.`, verdict: false };
  }

  return { title, subline: SUBLINE, rows, notice: noticeOf(run, settled), settled, unknown: false, hint: null };
}

/**
 * What the island plays. A round with counted, published digs replays them in the chain's order. A round whose
 * treasure is public but has no such dig only raises its chest. Null leaves the island at rest.
 */
export function roundPlanKindOf(run: RoundRun): "replay" | "chest" | null {
  const check = run.check;
  if (check === null || !treasureKnown(check)) return null;
  return isRoundReplay(check) ? "replay" : "chest";
}

/** The plan for a kind roundPlanKindOf has already chosen. */
export function buildRoundPlan(check: RoundCheck, kind: "replay" | "chest"): HuntPlan {
  const chain = check.chain;
  const treasure = check.treasure?.value ?? 0;
  const digs = kind === "replay" ? replayDigs(check) : [];
  const hit = digs.findIndex((entry) => entry.dig.square.value === treasure);
  const hunt: HeroHunt = {
    id: Number(chain.roundId),
    finishBlock: Number(chain.settleBlock ?? 0n),
    treasure,
    winnings: Number(check.pot?.value ?? 0n),
    firstHitIndex: hit === -1 ? null : hit,
    confirmReveal: "",
    digs: digs.map((entry) => ({
      square: entry.dig.square.value,
      clue: entry.dig.clue.value,
      squareHandle: "",
      clueHandle: "",
    })),
  };
  return buildPlan(hunt);
}

/** What the island shows, in words, for a reader who cannot see it. */
export function describeRound(run: RoundRun): string {
  const check = run.check;
  if (check === null || !treasureKnown(check)) return "The Soodu island, waiting for a round";
  const digs = replayDigs(check).length;
  const where = squareName(check.treasure!.value);
  return digs === 0 ? `Round ${check.chain.roundId}: the treasure was at ${where}` : `Round ${check.chain.roundId}: ${plural(digs, "published dig")} played back, the treasure at ${where}`;
}
