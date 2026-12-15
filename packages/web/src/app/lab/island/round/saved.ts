import type { RoundCheck } from "@/lib/game/islandCheck";

/** src/data/lab/round-checks.json: real round checks as the engine returned them, each bigint held as { $big }. */
export interface SavedRounds {
  savedAt: string;
  checks: Record<string, unknown>;
}

type Big = { $big: string };

function isBig(value: unknown): value is Big {
  return typeof value === "object" && value !== null && typeof (value as Big).$big === "string" && Object.keys(value).length === 1;
}

function thaw(value: unknown): unknown {
  if (isBig(value)) return BigInt(value.$big);
  if (Array.isArray(value)) return value.map(thaw);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, thaw(inner)]));
  return value;
}

/** The check as the engine returned it. */
export function reviveCheck(saved: unknown): RoundCheck {
  return thaw(saved) as RoundCheck;
}

/** What a saved check's name says, for the lab bar: its round, its stage and how many of its books were published. */
export function describeLabel(label: string): string {
  const match = /^(\d+)-s(\d)-p(\d+)$/.exec(label);
  if (match === null) return label;
  const [, round, stage, published] = match;
  const state = stage === "1" ? "open" : stage === "2" ? "won, sealed" : stage === "3" ? "reveal asked" : "revealed";
  const books = stage === "4" || stage === "3" ? `, ${published} published` : "";
  return `#${round} ${state}${books}`;
}
