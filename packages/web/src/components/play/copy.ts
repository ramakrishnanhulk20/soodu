import { HEAT } from "@/components/island/constants";
import { PRIZES } from "@/lib/heat";

export const CLUE_WORDS = ["Cold", "Cool", "Warm", "Hot", "Burning", "Found"] as const;

export const CLUE_SENTENCES = [
  "11 or more squares from the treasure.",
  "7 to 10 squares from the treasure.",
  "4 to 6 squares from the treasure.",
  "2 to 3 squares from the treasure.",
  "1 square from the treasure.",
  "This is the treasure.",
] as const;

export const PRIZE_LABELS = PRIZES.map((prize, i) => ({ dig: i + 1, prize }));

export function heatHex(clue: number): string {
  return HEAT[clue]?.hex ?? "#B9A8D6";
}

/** The four waits of one dig, in order, with the seconds the ring spends on each. */
export const STAGES = [
  { status: "sealing", line: "Sealing your square", sub: "Zama encrypts it in your browser · about 10 s", seconds: 10 },
  { status: "sending", line: "Digging", sub: "Privy sends it to Sepolia and pays the fee · about 12 s", seconds: 12 },
  { status: "settling", line: "Letting the dig settle", sub: "Two blocks, so your clue cannot vanish · about 12 s", seconds: 12 },
  { status: "opening", line: "Reading your clue", sub: "Only your key can open it · about 4 s", seconds: 4 },
] as const;

/** Words for the switch between what the player sees and what the chain holds. */
export const CHAIN_VIEW = {
  you: "What you see",
  chain: "What the chain sees",
  youShort: "You see",
  chainShort: "Chain sees",
  groupLabel: "Board view",
  captionTitle: "What the chain holds",
  captionBody: "Random-looking numbers. Your squares, your clues and your prize are encrypted for you alone. Not even we can read them.",
  counterNote: "Only you know.",
  // Picking is off while the board shows what the chain holds, so the hint must not ask for a tap.
  digHint: "Switch to You see to dig",
  peekLead: "Don't believe it?",
  peekLink: "Try to peek",
  sealing: "sealing…",
  sealingShort: "sealing",
} as const;

export const FINISHED_REVEAL_NOTE =
  "In about 19 minutes the treasure is revealed with Zama's signatures, and anyone can check every clue against it.";

/** The line on a start card that leads to the game's other mode. */
export const ISLAND_WAY = { lead: "On the shared island, everyone digs for one treasure and one pot.", link: "Play the shared island", href: "/island" } as const;
export const SOLO_WAY = { lead: "A solo hunt is yours alone: your own treasure, and a prize set by the dig you find it on.", link: "Play a solo hunt", href: "/play" } as const;

// Privy's own code when a guest signs in with an account that already has a wallet.
export const LINK_EXISTING_CODE = "linked_to_another_user";
