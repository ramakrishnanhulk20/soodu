import type { GamePhase } from "@/lib/game/machine";

/**
 * What each wait is doing and about how long it took when measured: one guest in a browser through Privy's
 * sponsored send on 6 December 2026 (ARCHITECTURE j12). A claim and a new round were not timed in a browser, so
 * theirs is the longest sponsored send measured that day.
 */
export const WAITS: Record<string, string> = {
  "Signing your permit": "One signature, so your key can open your own clues",
  "Minting 100 test cUSDT": "Free test money. Privy sends it and pays the fee · about 10 s",
  "Sealing your entry fee": "Zama encrypts 5 cUSDT in your browser · about 20 s",
  "Buying your book": "Privy sends it to Sepolia and pays the fee · about 15 s",
  "Checking that your book was counted": "The pot must have grown by your 4.5 cUSDT · about 9 s",
  "Checking for the treasure": "Zama opens the round's public marker · about 5 s",
  "Opening your balance": "Only your key can open it · about 5 s",
  "Opening your payout": "Only your key can open it · about 5 s",
  "The treasure is found. Closing the round.": "One transaction pays the pot and opens the next round · about 6 s",
  "Closing the round needs another try. Sending it again.": "The first send did not land · about 6 s",
  "Claiming the pot": "Privy sends it to Sepolia and pays the fee · under 20 s",
  "Opening a new round": "Privy sends it to Sepolia and pays the fee · under 20 s",
};

/** The two waits of buying a book that the card lists before the book exists. */
export const BUY_STEPS = [
  { status: "Sealing your entry fee", text: "Sealing your entry fee", time: "about 20 s: the round is checked, then Zama encrypts 5 cUSDT in your browser" },
  { status: "Buying your book", text: "Buying your book", time: "about 15 s" },
] as const;

/** The engine's own words the moment a book exists: the buy's last state and the note that lingers after it. */
const BOUGHT_NOTE = /^Book \d+: six shovels$/;

export function isBuying(status: string | null): boolean {
  return BUY_STEPS.some((step) => step.status === status);
}

export function isBoughtNote(status: string | null): boolean {
  return status !== null && BOUGHT_NOTE.test(status);
}

export const BOOK_RULE =
  "A book is for this round only. If someone else finds the treasure first, your unused shovels are void and your fee stays in their pot.";

export const BURIED_NOTE = "This round's treasure is already buried. Nobody can see where: not you, not the other players, not us, not the chain.";

export const UNCOUNTED_CLUE_TEXT = "This book was not counted, so this clue says nothing.";

export const UNCOUNTED_BODY =
  "Either its fee did not cover 5 cUSDT or the treasure was found before it landed. Nothing was spent. Its shovels read nothing, so buy another book to dig.";

export const PRICE_SPLIT = "Of your 5 cUSDT, 4.5 goes into this pot and 0.5 starts the next one.";

/** The chain view's caption on the island, where the pot and the found marker are public and the rest is not. */
export const ISLAND_CHAIN_CAPTION =
  "Random-looking numbers. Your squares and your clues are encrypted for you alone. Not even we can read them. Only the pot and the found marker can be opened by anyone.";

export const CLOSE_BODY = "Closing pays the whole pot to the finder and opens the next round. Anyone can press it.";

/** About 19 minutes: SharedIsland.REVEAL_DELAY_BLOCKS is 96 blocks of 12 seconds. */
export const REVEAL_NOTE = "In about 19 minutes anyone can reveal this round's treasure and check every published clue against it.";

/*
 * The solo engine's phases in which it is sending from this same wallet. The island's own sends wait for it
 * (islandMachine's SOLO_IDLE is the other half of this list), so the screen says why nothing moves.
 */
const SOLO_SENDING: ReadonlySet<GamePhase> = new Set<GamePhase>(["starting", "busy", "padding", "finishing"]);

export function soloIsSending(phase: GamePhase): boolean {
  return SOLO_SENDING.has(phase);
}
