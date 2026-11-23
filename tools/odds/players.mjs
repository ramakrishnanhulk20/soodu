// Two simple players on the live rules: a 16x16 island, clue thresholds 1, 3, 6, 10, six shovels.
// "careful" always digs the square that splits the remaining squares most evenly. "sensible" digs the
// middle of what is left, the way a person might. Neither looks at the prizes, so neither is best play:
// solve.c gives that. Prints how often each finds the treasure on each dig and what it gets back.
const SIZE = 16, N = SIZE * SIZE, T = [1, 3, 6, 10];
const xs = Array.from({ length: N }, (_, i) => i % SIZE);
const ys = Array.from({ length: N }, (_, i) => Math.floor(i / SIZE));
const dist = (a, b) => Math.abs(xs[a] - xs[b]) + Math.abs(ys[a] - ys[b]);
const band = (d) => { if (d === 0) return 0; for (let i = 0; i < T.length; i++) if (d <= T[i]) return i + 1; return T.length + 1; };

function solverPick(cands) {
  const isCand = new Uint8Array(N); for (const c of cands) isCand[c] = 1;
  let best = -1, bestScore = Infinity; const counts = new Int32Array(T.length + 2);
  for (let dig = 0; dig < N; dig++) {
    counts.fill(0); for (const c of cands) counts[band(dist(dig, c))]++;
    let s = 0; for (let b = 1; b < counts.length; b++) s += counts[b] * counts[b];
    s = s / cands.length - (isCand[dig] ? 0.5 : 0);
    if (s < bestScore) { bestScore = s; best = dig; }
  }
  return best;
}
function humanPick(cands) {
  let mx = 0, my = 0; for (const c of cands) { mx += xs[c]; my += ys[c]; } mx /= cands.length; my /= cands.length;
  let best = cands[0], bd = Infinity;
  for (const c of cands) { const d = Math.abs(xs[c] - mx) + Math.abs(ys[c] - my); if (d < bd) { bd = d; best = c; } }
  return best;
}
function play(t, pick) {
  let cands = Array.from({ length: N }, (_, i) => i);
  for (let n = 1; n <= 30; n++) {
    const dig = pick(cands); const b = band(dist(dig, t)); if (b === 0) return n;
    cands = cands.filter((c) => c !== dig && band(dist(dig, c)) === b);
  }
  return 31;
}
const tables = { "100,25,10,6,3,1": [100, 25, 10, 6, 3, 1] };
for (const [label, pick] of [["careful", solverPick], ["sensible", humanPick]]) {
  const counts = new Array(32).fill(0);
  for (let t = 0; t < N; t++) counts[play(t, pick)]++;
  const byDig = counts.slice(1, 7);
  const missed = N - byDig.reduce((a, b) => a + b, 0);
  console.log(`${label}: found on dig 1..6 (out of ${N} treasures): ${byDig.join(", ")}; not found within six: ${missed}`);
  for (const [name, prizes] of Object.entries(tables)) {
    const back = byDig.reduce((a, c, i) => a + c * prizes[i], 0) / N;
    console.log(`  prizes ${name}: average back per hunt ${back.toFixed(3)} cUSDT on a 5 cUSDT entry = ${((back / 5) * 100).toFixed(1)}%`);
  }
}
