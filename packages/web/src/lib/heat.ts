export const GRID = 16;
export const SQUARES = GRID * GRID;
export const PRIZES = [100, 25, 10, 6, 3, 1] as const;

export function column(square: number): number {
  return square & 0x0f;
}

export function row(square: number): number {
  return square >> 4;
}

export function dist(a: number, b: number): number {
  return Math.abs(column(a) - column(b)) + Math.abs(row(a) - row(b));
}

export function clue(d: number): number {
  if (d === 0) return 5;
  if (d <= 1) return 4;
  if (d <= 3) return 3;
  if (d <= 6) return 2;
  if (d <= 10) return 1;
  return 0;
}

export interface DigReading {
  square: number;
  clue: number;
}

export function candidatesAfter(digs: readonly DigReading[]): number[] {
  const left: number[] = [];
  for (let t = 0; t < SQUARES; t++) {
    let possible = true;
    for (const dig of digs) {
      if (clue(dist(t, dig.square)) !== dig.clue) {
        possible = false;
        break;
      }
    }
    if (possible) left.push(t);
  }
  return left;
}
