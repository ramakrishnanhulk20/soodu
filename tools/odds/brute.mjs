// Plain expectimax straight from the definition, used only to check solve.c on small boards.
// Every square is tried at every node, no pruning, no symmetry, and no shortcuts except the
// last dig.
// The memo only remembers answers already computed, so it cannot change any value.
// Usage: node brute.mjs G D p0 .. p(D-1)
const [G, D, ...prizes] = process.argv.slice(2).map(Number);
const N = G * G;
const clue = (q, t) => {
  const d = Math.abs((q % G) - (t % G)) + Math.abs(Math.floor(q / G) - Math.floor(t / G));
  if (d === 0) return 5;
  if (d <= 1) return 4;
  if (d <= 3) return 3;
  if (d <= 6) return 2;
  if (d <= 10) return 1;
  return 0;
};
const memo = new Map();
// Prize total over the treasure squares in `cands`, with digs k..D-1 still to make.
function value(cands, k) {
  if (cands.length === 0 || k === D) return 0;
  // With one dig left nothing can be learned in time, so digging any possible square is best
  // and finds exactly one of them. Without this, 16x16 boards are out of reach for this check.
  if (k === D - 1) return prizes[k];
  const key = k + ":" + cands.join(",");
  const seen = memo.get(key);
  if (seen !== undefined) return seen;
  let best = -Infinity;
  for (let q = 0; q < N; q++) {
    const groups = [[], [], [], [], []];
    let total = 0;
    for (const t of cands) {
      const c = clue(q, t);
      if (c === 5) total += prizes[k];
      else groups[c].push(t);
    }
    for (const g of groups) total += value(g, k + 1);
    if (total > best) best = total;
  }
  memo.set(key, best);
  return best;
}
const t0 = Date.now();
const total = value(Array.from({ length: N }, (_, i) => i), 0);
console.log(`brute ${G}x${G}, ${D} digs, prizes ${prizes.join(",")}: total ${total} over ${N} squares = ${(total / N).toFixed(6)}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
