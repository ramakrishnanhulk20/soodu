import { CLUE_WORDS } from "@/components/play/copy";
import { squareName } from "@/components/play/squareName";
import { formatCusdt } from "@/lib/game/machine";
import type { CheckStep, HuntChain, HuntCheck } from "@/lib/game/reveal";
import type { HeroHunt } from "@/lib/replays";
import { buildPlan, type HuntPlan } from "@/lib/timeline";
import type { CheckRun } from "./types";

export const ETHERSCAN = "https://sepolia.etherscan.io";
export const BLOCK_SECONDS = 12;

const STEP_ORDER: CheckStep[] = ["read", "opened", "signed", "rules"];
const UNVERIFIED = "Zama's KMSVerifier did not confirm these values, so none of them count.";

export type RowStatus = "waiting" | "running" | "checked" | "failed";
export type DetailPart = string | { href: string; text: string };

export interface LedgerRow {
  key: string;
  kind: "step" | "dig";
  status: RowStatus;
  title: string;
  detail: DetailPart[];
  /** Measured seconds, live runs only. */
  seconds: number | null;
  /** A dig row's transaction link. */
  tx: string | null;
}

export type NoticeKind = "unpublished" | "stage2" | "fair" | "relayer" | "network";

export interface LedgerView {
  title: { text: string; verdict: boolean };
  subline: string;
  rows: LedgerRow[];
  notice: { kind: NoticeKind; text: string } | null;
  /** The check is finished and, for a replay, every dig row has landed. */
  settled: boolean;
  unknown: boolean;
  /** A line under the subline, used only by the real route when it has no hunt yet. */
  hint: string | null;
}

export const SUBLINE = "Your browser checks this itself, against the chain and Zama's own signatures. Nothing on this page comes from our server.";
export const UNKNOWN_LINE = "There is no hunt with that number.";

/** The real route with no hunt number in its address: nothing is wrong, so it asks for one. */
export const BLANK_VIEW: LedgerView = {
  title: { text: "Check a hunt.", verdict: false },
  subline: SUBLINE,
  rows: [],
  notice: null,
  settled: false,
  unknown: false,
  hint: "Type a hunt number to check it.",
};

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function clueWord(clue: number): string {
  return clue >= 0 && clue <= 5 ? CLUE_WORDS[clue] : "no clue (unpaid)";
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function seconds(from: number | undefined, to: number | undefined): number | null {
  return from === undefined || to === undefined ? null : Math.max(0, to - from) / 1000;
}

function lastEvent(run: CheckRun): number {
  let last = -1;
  STEP_ORDER.forEach((step, index) => {
    if (run.at[step] !== undefined) last = index;
  });
  return last;
}

/** A published hunt with paid digs is replayed on the island, dig by dig. Every other hunt only shows its chest. */
export function isReplay(check: HuntCheck | null): boolean {
  return check !== null && check.chain.published && check.paid?.value === true && check.digs.length > 0 && check.treasure?.verified === true;
}

/** The treasure step has finished: at once for a stored treasure, after the signature check for one opened here. */
export function treasureTicked(run: CheckRun): boolean {
  const chain = run.chain;
  if (chain === null) return false;
  if (chain.stage === 4) return run.at.read !== undefined;
  if (chain.stage === 3) return run.at.signed !== undefined && run.check !== null;
  return false;
}

/** How many dig rows are on show: the clock's count for a replay, all of them at once for any other published hunt. */
export function shownDigs(run: CheckRun, landed: number): number {
  const check = run.check;
  if (check === null || !check.chain.published || check.treasure?.verified !== true || run.at.rules === undefined) return 0;
  return isReplay(check) ? Math.min(landed, check.digs.length) : check.digs.length;
}

export function isSettled(run: CheckRun, landed: number): boolean {
  const check = run.check;
  const chain = run.chain;
  if (chain === null || run.failure !== null) return false;
  if (chain.stage <= 2) return run.at.read !== undefined;
  if (!chain.published) return treasureTicked(run);
  if (check === null || run.at.rules === undefined) return false;
  return isReplay(check) ? landed >= check.digs.length : true;
}

function firstHitOf(check: HuntCheck): number {
  const treasure = check.treasure?.value;
  return check.digs.findIndex((dig) => dig.square.value === treasure);
}

function prizeDetail(check: HuntCheck): string {
  const winnings = check.winnings?.value ?? 0n;
  const byRule = check.winningsByRule ?? 0n;
  const hit = firstHitOf(check);
  if (check.paid?.value !== true) return "0 cUSDT. An unpaid hunt never pays.";
  if (hit === -1) return "0 cUSDT. No dig found the treasure.";
  return `${formatCusdt(winnings)} cUSDT paid. The rule pays ${formatCusdt(byRule)} cUSDT for a find on dig ${hit + 1}.`;
}

export function minutesFor(blocks: number): number {
  return Math.ceil((blocks * BLOCK_SECONDS) / 60);
}

function noticeOf(run: CheckRun, chain: HuntChain | null, settled: boolean): LedgerView["notice"] {
  if (run.failure === "relayer") return { kind: "relayer", text: "Zama's relayer did not open the values. Try again in a minute." };
  if (run.failure === "network") return { kind: "network", text: "Sepolia did not answer. Try again." };
  if (chain === null) return null;
  if (chain.stage === 2 && run.at.read !== undefined && chain.revealAt !== null) {
    const blocks = chain.revealAt - chain.readAt;
    if (blocks <= 0n) return { kind: "stage2", text: "The treasure can be revealed now. Anyone may do it." };
    return { kind: "stage2", text: `The treasure can be revealed in ${blocks} blocks, about ${minutesFor(Number(blocks))} minutes.` };
  }
  if ((chain.stage === 3 || chain.stage === 4) && !chain.published && treasureTicked(run)) {
    return { kind: "unpublished", text: "The player has not published this hunt. Only the treasure is public. The digs and clues stay sealed unless the player publishes them." };
  }
  if (settled && chain.published && run.check?.fair === true) {
    return { kind: "fair", text: "Every clue this player was given matches the contract's rule for the revealed treasure." };
  }
  return null;
}

/** The ledger as the screen draws it, worked out from the run alone so no row can tick ahead of its event. */
export function ledgerOf(run: CheckRun, landed: number): LedgerView {
  if (run.failure === "unknown" || run.huntId === null) {
    return { title: { text: "No such hunt.", verdict: false }, subline: UNKNOWN_LINE, rows: [], notice: null, settled: false, unknown: true, hint: null };
  }
  const id = run.huntId;
  const chain = run.chain;
  const check = run.check;
  const stage = chain?.stage ?? null;
  const published = chain?.published ?? false;
  const last = lastEvent(run);
  const failed = run.failure !== null;
  const settled = isSettled(run, landed);

  const readTicked = run.at.read !== undefined;
  const bTicked = treasureTicked(run);
  const bFailed = bTicked && stage === 3 && check?.treasure?.verified === false;
  const openedTicked = run.at.opened !== undefined;
  const signedTicked = run.at.signed !== undefined && check !== null;
  const verified = check?.paid?.verified === true;

  const rows: LedgerRow[] = [];
  let failureTaken = false;
  const statusOf = (ticked: boolean, bad: boolean, active: boolean): RowStatus => {
    if (ticked) return bad ? "failed" : "checked";
    if (!active) return "waiting";
    if (run.over && failed) {
      if (failureTaken) return "waiting";
      failureTaken = true;
      return "failed";
    }
    return "running";
  };

  rows.push({
    key: "read",
    kind: "step",
    status: statusOf(readTicked, false, last < 0),
    title: "Read the hunt from Sepolia",
    detail: readTicked && chain !== null
      ? [
          "Block ",
          { href: `${ETHERSCAN}/block/${chain.readAt}`, text: String(chain.readAt) },
          " · player ",
          { href: `${ETHERSCAN}/address/${chain.player}`, text: shortAddress(chain.player) },
          ` · ${plural(chain.digs, "dig")}`,
        ]
      : [],
    seconds: run.measured ? seconds(0, run.at.read) : null,
    tx: null,
  });

  const sealed = stage === 1 || stage === 2;
  let treasureDetail: DetailPart[] = [];
  if (sealed && readTicked) treasureDetail = ["It opens after the hunt ends and the reveal delay passes."];
  else if (bFailed) treasureDetail = [UNVERIFIED];
  else if (bTicked && stage === 4 && chain?.clearTreasure != null) {
    treasureDetail = [`${squareName(chain.clearTreasure)}, stored by the game only after its own check of their signatures`];
  } else if (bTicked && stage === 3 && check?.treasure) {
    treasureDetail = [`${squareName(check.treasure.value)}, opened in your browser and checked with Zama's KMSVerifier`];
  }
  rows.push({
    key: "treasure",
    kind: "step",
    status: statusOf(bTicked, bFailed, stage === 3 && last >= 0),
    title: sealed && readTicked ? "Treasure still sealed" : "Treasure revealed by Zama's key holders",
    detail: treasureDetail,
    seconds: run.measured && stage === 3 ? seconds(run.at.read, run.at.signed) : null,
    tx: null,
  });

  if (published) {
    rows.push({
      key: "opened",
      kind: "step",
      status: statusOf(openedTicked, false, last >= 0 && !openedTicked),
      title: "Opened every dig in your browser",
      detail: openedTicked && chain !== null ? [`${2 * chain.digs + 3} values from Zama's public decryption`] : [],
      seconds: run.measured ? seconds(run.at.read, run.at.opened) : null,
      tx: null,
    });
    rows.push({
      key: "signed",
      kind: "step",
      status: statusOf(signedTicked, signedTicked && !verified, openedTicked && !signedTicked),
      title: "Signed by Zama's key holders",
      detail: signedTicked ? [verified ? "Zama's KMSVerifier said yes to exactly these values." : "Zama's KMSVerifier did not confirm these values, so none of them count."] : [],
      seconds: run.measured ? seconds(run.at.opened, run.at.signed) : null,
      tx: null,
    });

    const shown = shownDigs(run, landed);
    if (check !== null) {
      const unpaid = check.paid?.value !== true;
      check.digs.slice(0, shown).forEach((dig, k) => {
        rows.push({
          key: `dig-${k}`,
          kind: "dig",
          status: dig.fair ? "checked" : "failed",
          title: `Dig ${k + 1} · ${squareName(dig.square.value)} · ${unpaid ? "no clue (unpaid)" : clueWord(dig.clue.value)}`,
          detail: [`The contract's own rule says ${unpaid ? "no clue (unpaid)" : clueWord(dig.clueByRule)}`],
          seconds: null,
          tx: dig.tx,
        });
      });
    }

    const prizeOk = check !== null && check.winnings !== null && check.winnings.value === check.winningsByRule && verified;
    rows.push({
      key: "prize",
      kind: "step",
      status: statusOf(settled && check !== null, settled && !prizeOk, signedTicked && !settled),
      title: "Prize",
      detail: settled && check !== null ? [verified ? prizeDetail(check) : UNVERIFIED] : [],
      seconds: run.measured ? seconds(run.at.signed, run.at.rules) : null,
      tx: null,
    });
  }

  let title = { text: `Checking hunt #${id}`, verdict: false };
  if (readTicked && stage === 1) title = { text: "Still being played.", verdict: false };
  else if (readTicked && stage === 2) title = { text: "Finished.", verdict: false };
  else if (stage !== null && stage >= 3 && !published && bTicked) {
    title = bFailed ? { text: "Not fair.", verdict: true } : { text: `Treasure: ${squareName(chain?.clearTreasure ?? check?.treasure?.value ?? 0)}.`, verdict: false };
  } else if (published && settled && check !== null) {
    title = { text: check.fair === true ? "Fair." : "Not fair.", verdict: true };
  }

  return { title, subline: SUBLINE, rows, notice: noticeOf(run, chain, settled), settled, unknown: false, hint: null };
}

function chestHunt(id: bigint, finishBlock: bigint, treasure: number): HeroHunt {
  return { id: Number(id), finishBlock: Number(finishBlock), treasure, winnings: 0, firstHitIndex: null, confirmReveal: "", digs: [] };
}

/**
 * What the island plays. A paid, published hunt replays every dig once the rules step ticks. A hunt that is
 * revealed but not published, unpaid or empty only raises its chest, when the treasure step ticks. Null leaves the
 * island at rest.
 */
export function planKindOf(run: CheckRun): "replay" | "chest" | null {
  const chain = run.chain;
  const check = run.check;
  if (chain === null || chain.stage < 3) return null;
  if (!chain.published) {
    if (!treasureTicked(run) || check?.treasure?.verified === false) return null;
    const treasure = chain.clearTreasure ?? check?.treasure?.value ?? null;
    return treasure === null ? null : "chest";
  }
  if (check === null || run.at.rules === undefined || check.treasure === null || !check.treasure.verified) return null;
  return isReplay(check) ? "replay" : "chest";
}

/** The plan for a kind planKindOf has already chosen. */
export function buildIslandPlan(run: CheckRun, kind: "replay" | "chest"): HuntPlan {
  const chain = run.chain!;
  const check = run.check;
  const treasure = chain.clearTreasure ?? check?.treasure?.value ?? 0;
  if (kind === "chest" || check === null) return buildPlan(chestHunt(chain.huntId, chain.finishBlock, treasure));
  const hit = firstHitOf(check);
  const hunt: HeroHunt = {
    id: Number(chain.huntId),
    finishBlock: Number(chain.finishBlock),
    treasure: check.treasure?.value ?? treasure,
    winnings: Number(check.winnings?.value ?? 0n),
    firstHitIndex: hit === -1 ? null : hit,
    confirmReveal: "",
    digs: check.digs.map((dig, k) => ({
      square: dig.square.value,
      clue: dig.clue.value,
      squareHandle: chain.handles.squares[k] ?? "",
      clueHandle: chain.handles.clues[k] ?? "",
    })),
  };
  return buildPlan(hunt);
}
