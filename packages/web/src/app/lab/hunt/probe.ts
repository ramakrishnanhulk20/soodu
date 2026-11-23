import { formatUnits } from "viem";
import type { HuntChain, HuntCheck } from "@/lib/game/reveal";

declare global {
  interface Window {
    __sooduHunt?: unknown;
    __sooduHuntProbe?: unknown;
  }
}

export const NO_HUNT = "There is no hunt with that number.";

let cspViolations = 0;
if (typeof document !== "undefined") {
  document.addEventListener("securitypolicyviolation", () => {
    cspViolations++;
  });
}

export function cspCount(): number {
  return cspViolations;
}

/**
 * A value the probe keeps outside React. The Zama provider mounts above the probe once the wallet exists, which
 * remounts it, and a run must neither restart nor lose what it recorded.
 */
export function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    initial,
    get: () => value,
    set: (next: T) => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Plain JSON, bigints as decimal strings, for the page and for the runner. */
export function plain(value: unknown): unknown {
  return value === null || value === undefined ? null : JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v)));
}

export function idParam(): string | null {
  return new URLSearchParams(window.location.search).get("id");
}

const STAGES = { 1: "live", 2: "finished", 3: "reveal requested", 4: "revealed" } as const;

const squareName = (square: number) => `${square} (column ${square % 16}, row ${Math.floor(square / 16)})`;
const label = (verified: boolean) => (verified ? "verified" : "unverified");
const cusdt = (base: bigint) => `${formatUnits(base, 6)} cUSDT`;

export function chainLines(chain: HuntChain): string[] {
  const lines = [`Hunt ${chain.huntId}: ${STAGES[chain.stage]}, ${chain.digs} digs, player ${chain.player}, read at block ${chain.readAt}.`];
  if (chain.stage === 1) lines.push("Nothing is public while the hunt is live.");
  if (chain.stage === 2) lines.push(`The treasure opens at block ${chain.revealAt}.`);
  if (chain.clearTreasure !== null) lines.push(`Stored treasure: square ${squareName(chain.clearTreasure)}.`);
  lines.push(chain.published ? "Published." : "The player has not published this hunt.");
  return lines;
}

export function checkLines(check: HuntCheck): string[] {
  const lines = chainLines(check.chain);
  if (check.treasure !== null) lines.push(`Treasure: square ${squareName(check.treasure.value)}, ${label(check.treasure.verified)}.`);
  for (const dig of check.digs) {
    lines.push(
      `Dig ${dig.index + 1}: square ${dig.square.value} ${label(dig.square.verified)}, clue ${dig.clue.value} ${label(dig.clue.verified)}, ` +
        `the rule gives ${dig.clueByRule}, ${dig.fair ? "fair" : "unfair"}, tx ${dig.tx ?? "none found"}.`,
    );
  }
  if (check.paid !== null) lines.push(`Paid: ${check.paid.value ? "yes" : "no"}, ${label(check.paid.verified)}.`);
  if (check.winnings !== null && check.winningsByRule !== null) {
    lines.push(`Winnings: ${cusdt(check.winnings.value)}, ${label(check.winnings.verified)}; the prize table gives ${cusdt(check.winningsByRule)}.`);
  }
  lines.push(`Fair: ${check.fair === null ? "not enough is public to say" : check.fair ? "yes" : "no"}.`);
  return lines;
}
