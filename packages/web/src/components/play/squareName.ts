import { column, row } from "@/lib/heat";

/** A square's name like a chess board: column A to P from the low nibble, row 1 to 16 from the high nibble plus 1. */
export function squareName(square: number): string {
  return `${String.fromCharCode(65 + column(square))}${row(square) + 1}`;
}
