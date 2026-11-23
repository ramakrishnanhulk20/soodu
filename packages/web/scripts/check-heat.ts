import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { candidatesAfter, clue, dist, PRIZES } from "../src/lib/heat.ts";

const file = fileURLToPath(new URL("../src/data/replays.json", import.meta.url));
const replays = JSON.parse(readFileSync(file, "utf8"));

let failures = 0;
function fail(message: string) {
  failures++;
  console.error(`FAIL ${message}`);
}

// Second copy of the rules, written straight from the written spec and sharing nothing with heat.ts.
function referenceDistance(a: number, b: number): number {
  const colA = a % 16;
  const rowA = Math.floor(a / 16);
  const colB = b % 16;
  const rowB = Math.floor(b / 16);
  return Math.abs(colA - colB) + Math.abs(rowA - rowB);
}

function referenceClue(d: number): number {
  if (d === 0) return 5;
  if (d >= 1 && d <= 1) return 4;
  if (d >= 2 && d <= 3) return 3;
  if (d >= 4 && d <= 6) return 2;
  if (d >= 7 && d <= 10) return 1;
  return 0;
}

let pairs = 0;
for (let a = 0; a < 256; a++) {
  for (let b = 0; b < 256; b++) {
    pairs++;
    const want = referenceDistance(a, b);
    if (dist(a, b) !== want) fail(`dist(${a}, ${b}) is ${dist(a, b)}, reference says ${want}`);
    if (clue(dist(a, b)) !== referenceClue(want)) {
      fail(`clue(dist(${a}, ${b})) is ${clue(dist(a, b))}, reference says ${referenceClue(want)}`);
    }
  }
}
console.log(`pairs compared with the reference copy: ${pairs}`);

let digsChecked = 0;
let unpaidSkipped = 0;
for (const hunt of replays.hunts) {
  if (hunt.paid !== true) {
    unpaidSkipped += hunt.digs.length;
    continue;
  }
  const counts: number[] = [256];
  const seen: { square: number; clue: number }[] = [];
  let firstHit: number | null = null;
  for (const dig of hunt.digs) {
    digsChecked++;
    const got = clue(dist(hunt.treasure, dig.square));
    if (got !== dig.clue) {
      fail(`hunt ${hunt.id} dig ${dig.index}: heat says ${got}, chain says ${dig.clue}`);
    }
    if (dig.clue === 5 && firstHit === null) firstHit = dig.index;
    seen.push({ square: dig.square, clue: dig.clue });
    const left = candidatesAfter(seen);
    if (!left.includes(hunt.treasure)) fail(`hunt ${hunt.id} dig ${dig.index}: treasure ruled out`);
    counts.push(left.length);
  }
  if (firstHit !== hunt.firstHitIndex) {
    fail(`hunt ${hunt.id}: first hit is ${firstHit}, export says ${hunt.firstHitIndex}`);
  }
  if (hunt.firstHitIndex !== null) {
    const prize = PRIZES[hunt.firstHitIndex] * 1e6;
    if (prize !== hunt.winnings) fail(`hunt ${hunt.id}: winnings ${hunt.winnings}, prize table says ${prize}`);
  }
  console.log(`hunt ${hunt.id}: treasure ${hunt.treasure}, candidates after each dig: ${counts.join(" ")}`);
}
console.log(`digs checked against the chain clue: ${digsChecked}, unpaid digs skipped: ${unpaidSkipped}`);

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("check:heat passed");
