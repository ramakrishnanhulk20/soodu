import { candidatesAfter, clue, dist } from "@/lib/heat";

export type SolverPick = { square: number; possible: number; worstCase: number };

function randomBelow(n: number): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % n;
}

/**
 * The solver's next square, with heat.ts: among the squares still possible, the one whose worst-case clue leaves
 * the fewest possible, ties broken at random. A hit leaves nothing to search, so only clues 0 to 4 count. With no
 * square possible (an unpaid hunt reads 7 everywhere) it falls back to a random square.
 */
export function solverPick(digs: readonly { square: number | null; clue: number | null }[]): SolverPick {
  const readings = digs.flatMap((dig) => (dig.square !== null && dig.clue !== null ? [{ square: dig.square, clue: dig.clue }] : []));
  const possible = candidatesAfter(readings);
  if (possible.length === 0) return { square: randomBelow(256), possible: 0, worstCase: 0 };
  let best = Infinity;
  let tied: number[] = [];
  for (const square of possible) {
    const left = [0, 0, 0, 0, 0];
    for (const treasure of possible) {
      const reading = clue(dist(treasure, square));
      if (reading < 5) left[reading]!++;
    }
    const worstCase = Math.max(...left);
    if (worstCase < best) {
      best = worstCase;
      tied = [square];
    } else if (worstCase === best) {
      tied.push(square);
    }
  }
  return { square: tied[randomBelow(tied.length)]!, possible: possible.length, worstCase: best };
}
