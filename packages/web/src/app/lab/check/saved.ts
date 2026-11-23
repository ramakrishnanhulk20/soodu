import type { CheckStep, HuntChain, HuntCheck } from "@/lib/game/reveal";

type SavedChain = Omit<HuntChain, "huntId" | "finishBlock" | "readAt" | "revealAt" | "dugTxs"> & {
  huntId: string;
  finishBlock: string;
  readAt: string;
  revealAt: string | null;
  dugTxs: { digIndex: number; hash: HuntChain["dugTxs"][number]["hash"]; block: string }[];
};

type SavedCheck = Omit<HuntCheck, "chain" | "winnings" | "winningsByRule"> & {
  chain: SavedChain;
  winnings: { value: string; verified: boolean } | null;
  winningsByRule: string | null;
};

/** src/data/lab/checks.json as it was saved from real checks: bigints are decimal strings. */
export interface SavedFile {
  savedAt: string;
  huntCount: string;
  checks: Record<string, SavedCheck>;
}

/** The check as the engine returned it: the decimal strings turned back into bigints. */
export function reviveCheck(saved: SavedCheck): HuntCheck {
  const { chain } = saved;
  return {
    ...saved,
    chain: {
      ...chain,
      huntId: BigInt(chain.huntId),
      finishBlock: BigInt(chain.finishBlock),
      readAt: BigInt(chain.readAt),
      revealAt: chain.revealAt === null ? null : BigInt(chain.revealAt),
      dugTxs: chain.dugTxs.map((dug) => ({ ...dug, block: BigInt(dug.block) })),
    },
    winnings: saved.winnings === null ? null : { ...saved.winnings, value: BigInt(saved.winnings.value) },
    winningsByRule: saved.winningsByRule === null ? null : BigInt(saved.winningsByRule),
  };
}

/** The gaps the saved check is played back with. They are for pacing only and are never shown as times. */
export const GAPS_MS: Record<CheckStep, number> = { read: 600, opened: 4200, signed: 700, rules: 900 };

/** The steps a live check of this hunt would report. */
export function stepsOf(check: HuntCheck): CheckStep[] {
  const { stage, published } = check.chain;
  if (stage <= 2) return ["read"];
  if (published) return ["read", "opened", "signed", "rules"];
  return stage === 3 ? ["read", "opened", "signed"] : ["read"];
}
