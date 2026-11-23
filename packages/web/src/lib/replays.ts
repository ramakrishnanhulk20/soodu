import raw from "@/data/replays.json";

export interface ReplayDig {
  index: number;
  square: number;
  clue: number;
  squareHandle: string;
  clueHandle: string;
  txHash: string;
  block: number;
}

export interface ReplayHunt {
  id: number;
  player: string;
  startBlock: number;
  finishBlock: number;
  treasure: number;
  paid: boolean;
  winnings: number;
  firstHitIndex: number | null;
  digs: ReplayDig[];
  txs: {
    start: string;
    finish: string;
    requestReveal: string;
    confirmReveal: string;
    publish: string;
  };
}

export interface ReplayFile {
  chainId: number;
  game: string;
  exportedAt: string;
  exportedAtBlock: number;
  hunts: ReplayHunt[];
}

// The slice of a hunt the hero needs. Proofs and other export fields stay out of the browser bundle.
export interface HeroHunt {
  id: number;
  finishBlock: number;
  treasure: number;
  winnings: number;
  firstHitIndex: number | null;
  confirmReveal: string;
  digs: { square: number; clue: number; squareHandle: string; clueHandle: string }[];
}

const NO_HIT = 6;

// Longest narrowing first: the hunt that found the treasure on the latest dig leads, a hunt with no hit counts
// as 6, and ties go to the lower id.
export function loadPaidHunts(): ReplayHunt[] {
  const file = raw as unknown as ReplayFile;
  return file.hunts
    .filter((hunt) => hunt.paid === true)
    .sort((a, b) => (b.firstHitIndex ?? NO_HIT) - (a.firstHitIndex ?? NO_HIT) || a.id - b.id);
}

export function loadHeroHunts(): HeroHunt[] {
  return loadPaidHunts().map((hunt) => ({
    id: hunt.id,
    finishBlock: hunt.finishBlock,
    treasure: hunt.treasure,
    winnings: hunt.winnings,
    firstHitIndex: hunt.firstHitIndex,
    confirmReveal: hunt.txs.confirmReveal,
    digs: [...hunt.digs]
      .sort((a, b) => a.index - b.index)
      .map((dig) => ({
        square: dig.square,
        clue: dig.clue,
        squareHandle: dig.squareHandle,
        clueHandle: dig.clueHandle,
      })),
  }));
}
