const HEX = "0123456789abcdef";
const SCRAMBLE_MS = 500;
const SETTLE_STEP_MS = 25;

// How long a line of handles flickers before every character has locked to the real value.
export const SETTLED_MS = SCRAMBLE_MS + 16 * SETTLE_STEP_MS;

// The two handle lines as the chain would show them. While the age is small the characters flicker, then they lock to
// the real handle one by one from the left.
export function scrambleHandles(squareHandle: string, clueHandle: string, age: number): [string, string] {
  const real = squareHandle.slice(2, 10) + clueHandle.slice(2, 10);
  let mixed = "";
  for (let i = 0; i < real.length; i++) {
    const settled = age >= SCRAMBLE_MS + i * SETTLE_STEP_MS;
    mixed += settled ? real[i] : HEX[Math.floor(Math.random() * 16)];
  }
  return [`0x${mixed.slice(0, 8)}…`, `0x${mixed.slice(8)}…`];
}
