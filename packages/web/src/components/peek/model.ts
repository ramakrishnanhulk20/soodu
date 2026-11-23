import type { Hex } from "viem";
import { type AccessAnswer, type Attempt, type PeekTarget, type Secret, judge } from "@/lib/game/peek";

export type CardId = "treasure" | "squares" | "clues" | "prize";
export type RowKey = "public" | "private" | "list";
export type RowStatus = "waiting" | "running" | "sealed" | "choice" | "leak" | "unknown";

/** What one card has tried so far. A null result means that step has not finished. */
export type CardRun = {
  running: RowKey | null;
  publicly: Attempt | null;
  privately: Attempt | null;
  access: Map<string, AccessAnswer> | null;
};

export const EMPTY_RUN: CardRun = { running: null, publicly: null, privately: null, access: null };

export type PeekRow = { key: RowKey; title: string; status: RowStatus; detail: string };

export type PeekCard = {
  id: CardId;
  title: string;
  blurb: string;
  secrets: Secret[];
  rows: PeekRow[];
  /** Every step has an answer. */
  done: boolean;
};

export type Verdict = "idle" | "sealed" | "leak" | "unknown";

const ROW_ORDER: RowKey[] = ["public", "private", "list"];

const ROW_TITLES: Record<RowKey, string> = {
  public: "Open it the way anyone could",
  private: "Open it with a wallet made in your browser just now",
  list: "So who can open it?",
};

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function group(target: PeekTarget, id: CardId): Secret[] {
  const kinds: Record<CardId, Secret["kind"][]> = {
    treasure: ["treasure"],
    squares: ["square"],
    clues: ["clue"],
    prize: ["paid", "winnings", "found"],
  };
  return target.plan.secrets.filter((secret) => kinds[id].includes(secret.kind));
}

function heading(id: CardId, count: number): { title: string; blurb: string } {
  switch (id) {
    case "treasure":
      return { title: "The treasure", blurb: "The one square it is buried under. Whoever reads this wins every time." };
    case "squares":
      return { title: "Where they dug", blurb: `The ${count} ${plural(count, "square", "squares")} this player chose.` };
    case "clues":
      return { title: "What they were told", blurb: `The ${count} ${plural(count, "clue", "clues")} the game gave back.` };
    case "prize":
      return { title: "What it paid", blurb: "Whether they paid to play, whether they found it, and what they won." };
  }
}

function attemptRow(key: "public" | "private", attempt: Attempt | null, running: boolean, onlyChoice: boolean): PeekRow {
  const title = ROW_TITLES[key];
  if (attempt === null) return { key, title, status: running ? "running" : "waiting", detail: "" };
  if (attempt.outcome === "refused") {
    return {
      key,
      title,
      status: "sealed",
      detail: key === "public" ? "Refused. Zama's access list does not mark it public." : "Refused. That wallet is not on Zama's access list.",
    };
  }
  if (attempt.outcome === "opened") {
    return onlyChoice
      ? { key, title, status: "choice", detail: "It opened, because this hunt's player chose to share it." }
      : { key, title, status: "leak", detail: "It opened. That must never happen." };
  }
  return {
    key,
    title,
    status: "unknown",
    detail: attempt.reason === "relayer" ? "The attempt did not finish: Zama's relayer did not answer." : "The attempt did not finish: Sepolia did not answer.",
  };
}

function listRow(id: CardId, secrets: Secret[], access: Map<string, AccessAnswer> | null, running: boolean): PeekRow {
  const title = ROW_TITLES.list;
  if (access === null) return { key: "list", title, status: running ? "running" : "waiting", detail: "" };
  const answers = secrets.map((secret) => ({ secret, answer: access.get(secret.id) }));
  if (answers.some((a) => a.answer === undefined)) return { key: "list", title, status: "unknown", detail: "Zama's access list did not answer." };
  const findings = answers.map((a) => judge(a.secret, a.answer!));
  if (findings.includes("leak")) {
    const leaked = answers.find((a) => judge(a.secret, a.answer!) === "leak")!.answer!;
    const who = leaked.publicly ? "Anyone" : leaked.stranger ? "A stranger's wallet" : leaked.owner ? "The game's owner" : "The player";
    return { key: "list", title, status: "leak", detail: `${who} is on Zama's access list for it. That must never happen.` };
  }
  const playerOnAll = answers.every((a) => a.answer!.player);
  const base =
    id === "clues" && playerOnAll
      ? "Zama's access list names the game contract and the hunt's own player. Nobody else, and not us."
      : "Zama's access list names the game contract and nobody else. Not the player. Not us.";
  if (findings.includes("choice")) {
    return { key: "list", title, status: "choice", detail: `${base} The paid flag is shared, by this player's own choice.` };
  }
  return { key: "list", title, status: "sealed", detail: base };
}

/** The cards the page shows for a hunt, each with the state of its three steps. */
export function cardsOf(target: PeekTarget, runs: Partial<Record<CardId, CardRun>>): PeekCard[] {
  const cards: PeekCard[] = [];
  for (const id of ["treasure", "squares", "clues", "prize"] as const) {
    const secrets = group(target, id);
    if (secrets.length === 0) continue;
    const run = runs[id] ?? EMPTY_RUN;
    // An open is the player's choice only when every value on the card is theirs to share, which is the paid flag alone.
    const onlyChoice = secrets.every((secret) => secret.kind === "paid");
    const rows = ROW_ORDER.map((key) =>
      key === "list" ? listRow(id, secrets, run.access, run.running === "list") : attemptRow(key, key === "public" ? run.publicly : run.privately, run.running === key, onlyChoice),
    );
    cards.push({ id, ...heading(id, secrets.length), secrets, rows, done: rows.every((row) => row.status !== "waiting" && row.status !== "running") });
  }
  return cards;
}

/** Sealed only once every step on every card has answered and none leaked or went unanswered. */
export function verdictOf(cards: readonly PeekCard[]): Verdict {
  const rows = cards.flatMap((card) => card.rows);
  if (rows.some((row) => row.status === "leak")) return "leak";
  if (cards.length === 0 || !cards.every((card) => card.done)) return "idle";
  return rows.some((row) => row.status === "unknown") ? "unknown" : "sealed";
}

/** Refusals so far, for the lock on the island to answer. */
export function refusalsOf(cards: readonly PeekCard[]): number {
  return cards.flatMap((card) => card.rows).filter((row) => row.status === "sealed" && row.key !== "list").length;
}

export function sublineOf(target: PeekTarget): string {
  const { chain } = target;
  const id = `Hunt #${chain.huntId}`;
  if (chain.published) return `${id} was published by its player: every dig, every clue and the prize are public now. There is nothing left to peek at.`;
  if (chain.stage === 1) return `${id} is still open. Its treasure is buried on Sepolia, encrypted. Go on: try to read it.`;
  if (chain.stage === 2) return `${id} is over, but nobody has revealed its treasure yet. It is still buried on Sepolia, encrypted. Go on: try to read it.`;
  return `${id} has ended and its treasure was revealed, but the player never published the digs. Where they dug and what they were told is still encrypted on Sepolia. Go on: try to read it.`;
}

export function shortHandle(handle: Hex): string {
  return `${handle.slice(0, 8)}…`;
}

export const ETHERSCAN = "https://sepolia.etherscan.io";
