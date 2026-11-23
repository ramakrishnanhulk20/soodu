export interface StepCopy {
  label: string;
  title: string;
  body: string;
}

export const LEAD = {
  eyebrow: "HOW IT WORKS",
  lines: ["Six steps.", "One island.", "Zero peeking."],
  body: "Scroll, and the island plays it out.",
};

export const STEPS: StepCopy[] = [
  {
    label: "Free test money",
    title: "Grab 100 test cUSDT.",
    body: "Sign in with Google or email, or play as a guest. We hand you 100 test cUSDT for free. No wallet, no gas: the game covers the fees.",
  },
  {
    label: "Pay to dig",
    title: "Pay 5. A secret treasure is buried.",
    body: "Five cUSDT starts your hunt. The game draws a treasure square that nobody can read: not you, not us, not even the chain.",
  },
  {
    label: "Dig and follow the heat",
    title: "Six digs. Hot or cold?",
    body: "Tap a square to dig. Each clue says how close you are: hot when you are near, cold when you are far. Six digs to find it.",
  },
  {
    label: "Only you can read it",
    title: "Your clue is yours alone.",
    body: "Your squares and clues are encrypted on chain. The game works out the clue without ever seeing it, and only your key can open it. Here is what everyone else sees.",
  },
  {
    label: "Find it, get paid",
    title: "Hit the treasure. Get paid in secret.",
    body: "Find it on dig 1 and win 100 cUSDT. Dig 6 still pays 1. Your prize arrives encrypted too, so nobody sees what you won.",
  },
  {
    label: "Proof, not promises",
    title: "Then everyone can check.",
    body: "About 19 minutes after you finish, the treasure is revealed with Zama's signatures. Anyone can check every clue against the game's own rule. Nobody can move the treasure, and nobody can peek.",
  },
];
