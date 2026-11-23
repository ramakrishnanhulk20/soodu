// Exact best-play value of the treasure hunt: expectimax over every adaptive digging strategy.
//
// The treasure is uniform over the G x G squares and every clue is a fixed function of the
// treasure, so after any history the treasure is uniform over the squares still consistent
// with the clues. Values are kept as prize totals summed over all treasure squares
// (count-weighted), which keeps the arithmetic in exact integers:
//   W(S, k) = max over squares q of [q in S] * P[k] + sum over clues c of W(S_c, k + 1)
// and the expected prize of a hunt is W(all squares, 0) / (G * G).
//
// Usage: solve G D p0 .. p(D-1) [-threads T] [-cache L] [-memo K] [-fee F] [-roots] [-tielast] [-nocaps]
//               [-plainbound]
//   -cache L   cache holds 2^L entries of 40 bytes (default 24, about 640 MB)
//   -memo K    cache nodes at dig index <= K (default D - 3, the deepest level worth caching)
//   -roots     print the exact value of every distinct first dig
//
// Requires a prize table that never increases along the digs; the small-set shortcuts and the
// upper bounds used for pruning rely on that.

#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define MAXN 256
#define NCLS 5
#define NEG (-1000000000)

typedef struct { uint64_t w[4]; } Set;

static int G, N, D, FEE = 5;
static int P[10];
static uint8_t CLS[MAXN][MAXN];
static Set MASK[MAXN][NCLS];
static Set FULL;
static int CAP[NCLS];
static int UBN[10][MAXN + 1];
static int PERM[8][MAXN];
static int memoMaxK;
static int printRoots = 0;
// Equal-valued digs: by default the first one tried is kept, with -tielast the last one. Values
// never change; only which optimal policy the walk follows, and so how finds spread over digs.
static int tieLast = 0;
// -nocaps drops the clue-group size limits from the pruning bound, leaving a looser bound that
// uses no geometry at all. Same answer, slower: a check that the limits never prune a better dig.
static int noCaps = 0;
// -plainbound replaces the pruning bound with "every possible square paid this dig's prize",
// which is obviously never too low. Much slower; used once as a check on the real board.
static int plainBound = 0;

static inline int popc(const Set *s) {
  return __builtin_popcountll(s->w[0]) + __builtin_popcountll(s->w[1]) + __builtin_popcountll(s->w[2]) +
         __builtin_popcountll(s->w[3]);
}
static inline int getbit(const Set *s, int i) { return (int)((s->w[i >> 6] >> (i & 63)) & 1); }
static inline void setbit(Set *s, int i) { s->w[i >> 6] |= 1ULL << (i & 63); }
static inline void andset(Set *o, const Set *a, const Set *b) {
  for (int j = 0; j < 4; j++) o->w[j] = a->w[j] & b->w[j];
}
static inline int anyand(const Set *a, const Set *b) {
  return ((a->w[0] & b->w[0]) | (a->w[1] & b->w[1]) | (a->w[2] & b->w[2]) | (a->w[3] & b->w[3])) != 0;
}
static inline int seteq(const Set *a, const Set *b) {
  return a->w[0] == b->w[0] && a->w[1] == b->w[1] && a->w[2] == b->w[2] && a->w[3] == b->w[3];
}
static inline int setcmp(const Set *a, const Set *b) {
  for (int j = 3; j >= 0; j--)
    if (a->w[j] != b->w[j]) return a->w[j] < b->w[j] ? -1 : 1;
  return 0;
}
static inline int firstbit(const Set *s) {
  for (int j = 0; j < 4; j++)
    if (s->w[j]) return j * 64 + __builtin_ctzll(s->w[j]);
  return -1;
}

static int clueOf(int d) {
  if (d == 0) return 5;
  if (d <= 1) return 4;
  if (d <= 3) return 3;
  if (d <= 6) return 2;
  if (d <= 10) return 1;
  return 0;
}

// The 8 symmetries of the square map clue patterns onto clue patterns, so a set and its mirror
// images have the same value. The cache stores only the smallest of the 8 images.
static void canon(const Set *s, Set *out) {
  *out = *s;
  for (int t = 1; t < 8; t++) {
    Set r = {{0, 0, 0, 0}};
    for (int j = 0; j < 4; j++) {
      uint64_t w = s->w[j];
      while (w) {
        int b = __builtin_ctzll(w);
        w &= w - 1;
        setbit(&r, PERM[t][j * 64 + b]);
      }
    }
    if (setcmp(&r, out) < 0) *out = r;
  }
}

// Shared cache, 4-way buckets, one spin lock per bucket so threads never read a half-written entry.
typedef struct { uint64_t w[4]; int32_t val; int32_t k1; } Entry;
#define WAYS 4
static Entry *cache;
static uint64_t nBuckets;
static char *locks;
static long long statHits, statMiss, statNodes;

static inline uint64_t hashSet(const Set *s, int k) {
  uint64_t h = 0x9E3779B97F4A7C15ULL * (uint64_t)(k + 1);
  for (int j = 0; j < 4; j++) {
    h ^= s->w[j];
    h *= 0xbf58476d1ce4e5b9ULL;
    h ^= h >> 29;
  }
  h ^= h >> 31;
  h *= 0x94d049bb133111ebULL;
  h ^= h >> 32;
  return h;
}
static inline void lockB(uint64_t b) {
  while (__atomic_test_and_set(&locks[b], __ATOMIC_ACQUIRE)) {
  }
}
static inline void unlockB(uint64_t b) { __atomic_clear(&locks[b], __ATOMIC_RELEASE); }

static int cacheGet(const Set *key, int k, int *val) {
  uint64_t b = hashSet(key, k) & (nBuckets - 1);
  int found = 0;
  lockB(b);
  Entry *e = &cache[b * WAYS];
  for (int i = 0; i < WAYS; i++)
    if (e[i].k1 == k + 1 && seteq((const Set *)e[i].w, key)) {
      *val = e[i].val;
      found = 1;
      break;
    }
  unlockB(b);
  return found;
}

// Evicts the entry deepest in the hunt, because the shallow ones cost the most to rebuild.
static void cachePut(const Set *key, int k, int val) {
  uint64_t b = hashSet(key, k) & (nBuckets - 1);
  lockB(b);
  Entry *e = &cache[b * WAYS];
  int slot = -1, worst = -1;
  for (int i = 0; i < WAYS; i++) {
    if (e[i].k1 == 0) { slot = i; break; }
    if (e[i].k1 == k + 1 && seteq((const Set *)e[i].w, key)) { slot = i; break; }
    if (e[i].k1 > worst) { worst = e[i].k1; slot = i; }
  }
  if (e[slot].k1 == 0 || e[slot].k1 >= k + 1) {
    memcpy(e[slot].w, key->w, sizeof key->w);
    e[slot].val = val;
    e[slot].k1 = k + 1;
  }
  unlockB(b);
}

// Two digs left: the last dig always finds the treasure when only one square is possible, so
// the second-to-last dig is worth P[k] if it hits plus P[k+1] for every distinct clue it can give.
static int w2(const Set *S, int k, int n, int *bestq) {
  int lim = n - 1 < NCLS ? n - 1 : NCLS;
  int bestnc = -1, bq = -1;
  for (int j = 0; j < 4; j++) {
    uint64_t w = S->w[j];
    while (w) {
      int q = j * 64 + __builtin_ctzll(w);
      w &= w - 1;
      int nc = 0;
      for (int c = 0; c < NCLS; c++) nc += anyand(S, &MASK[q][c]);
      if (nc > bestnc || (tieLast && nc == bestnc)) {
        bestnc = nc;
        bq = q;
        if (nc == lim && !tieLast) goto done;
      }
    }
  }
done:;
  int best = P[k] + P[k + 1] * bestnc;
  int outLim = n < NCLS ? n : NCLS;
  if (P[k + 1] * outLim > best) {
    for (int q = 0; q < N; q++) {
      if (getbit(S, q)) continue;
      int nc = 0;
      for (int c = 0; c < NCLS; c++) nc += anyand(S, &MASK[q][c]);
      if (P[k + 1] * nc > best || (tieLast && P[k + 1] * nc == best)) {
        best = P[k + 1] * nc;
        bq = q;
      }
    }
  }
  if (bestq) *bestq = bq;
  return best;
}

typedef struct { int q, hit, ub; uint8_t cnt[NCLS]; } Move;

static int cmpMove(const void *a, const void *b) {
  const Move *x = a, *y = b;
  if (x->ub != y->ub) return y->ub - x->ub;
  if (x->hit != y->hit) return y->hit - x->hit;
  return x->q - y->q;
}

static int solve(const Set *S, int k);

// Branch and bound over the digs at one node. Each dig gets an upper bound from the sizes of
// the clue groups it creates; digs are tried best bound first, and a dig is dropped as soon
// as its exact part so far plus the bound on the rest cannot beat the best dig already found.
static int nodeEval(const Set *S, int k, int n, int *bestq) {
  Move mv[MAXN];
  int nm = 0;
  for (int q = 0; q < N; q++) {
    int hit = getbit(S, q), nonempty = 0;
    Move *m = &mv[nm];
    int ub = hit ? P[k] : 0;
    for (int c = 0; c < NCLS; c++) {
      Set ch;
      andset(&ch, S, &MASK[q][c]);
      int cnt = popc(&ch);
      m->cnt[c] = (uint8_t)(cnt > 255 ? 255 : cnt);
      if (cnt) nonempty++;
      ub += UBN[k + 1][cnt];
    }
    // A dig off the possible squares that leaves them all in one clue group teaches nothing.
    if (!hit && nonempty <= 1) continue;
    m->q = q;
    m->hit = hit;
    m->ub = ub;
    nm++;
  }
  qsort(mv, nm, sizeof(Move), cmpMove);
  int best = -1, bq = -1;
  for (int i = 0; i < nm; i++) {
    Move *m = &mv[i];
    if (m->ub < best + !tieLast) break;
    int acc = m->hit ? P[k] : 0;
    int rem = m->ub - acc;
    int order[NCLS], no = 0;
    for (int c = 0; c < NCLS; c++)
      if (m->cnt[c]) order[no++] = c;
    for (int a = 1; a < no; a++)
      for (int b2 = a; b2 > 0 && m->cnt[order[b2]] > m->cnt[order[b2 - 1]]; b2--) {
        int t = order[b2];
        order[b2] = order[b2 - 1];
        order[b2 - 1] = t;
      }
    int aborted = 0;
    for (int a = 0; a < no; a++) {
      int c = order[a];
      Set ch;
      andset(&ch, S, &MASK[m->q][c]);
      int v = solve(&ch, k + 1);
      int u = UBN[k + 1][m->cnt[c]];
      if (v > u) {
        fprintf(stderr, "bound violated at k=%d n=%d: %d > %d\n", k + 1, m->cnt[c], v, u);
        exit(3);
      }
      rem -= u;
      acc += v;
      if (acc + rem < best + !tieLast) { aborted = 1; break; }
    }
    if (!aborted && (acc > best || (tieLast && acc == best))) {
      best = acc;
      bq = m->q;
    }
  }
  if (bestq) *bestq = bq;
  return best;
}

static int solve(const Set *S, int k) {
  int n = popc(S);
  if (n == 0 || k >= D) return 0;
  if (n == 1 || k == D - 1) return P[k];
  if (n == 2) return P[k] + P[k + 1];
  if (k == D - 2) return w2(S, k, n, NULL);
  Set key;
  int v;
  int useMemo = k <= memoMaxK;
  if (useMemo) {
    canon(S, &key);
    if (cacheGet(&key, k, &v)) {
      __atomic_fetch_add(&statHits, 1, __ATOMIC_RELAXED);
      return v;
    }
    __atomic_fetch_add(&statMiss, 1, __ATOMIC_RELAXED);
  }
  __atomic_fetch_add(&statNodes, 1, __ATOMIC_RELAXED);
  v = nodeEval(S, k, n, NULL);
  if (useMemo) cachePut(&key, k, v);
  return v;
}

static int bestMoveAt(const Set *S, int k, int n) {
  if (n <= 2 || k == D - 1) return firstbit(S);
  int q;
  if (k == D - 2) w2(S, k, n, &q);
  else nodeEval(S, k, n, &q);
  return q;
}

static long long found[10];
static long long walkTotal;

// Follows the chosen best dig at every node of the policy tree and counts where each treasure
// square is found, which also re-adds the prizes as an independent check of the solved total.
static void walk(const Set *S, int k) {
  int n = popc(S);
  if (n == 0 || k >= D) return;
  int q = bestMoveAt(S, k, n);
  if (getbit(S, q)) {
    found[k]++;
    walkTotal += P[k];
  }
  for (int c = 0; c < NCLS; c++) {
    Set ch;
    andset(&ch, S, &MASK[q][c]);
    walk(&ch, k + 1);
  }
}

static void buildTables(void) {
  memset(&FULL, 0, sizeof FULL);
  for (int i = 0; i < N; i++) setbit(&FULL, i);
  for (int q = 0; q < N; q++) {
    for (int c = 0; c < NCLS; c++) memset(&MASK[q][c], 0, sizeof(Set));
    for (int t = 0; t < N; t++) {
      int d = abs(q % G - t % G) + abs(q / G - t / G);
      CLS[q][t] = (uint8_t)clueOf(d);
      if (CLS[q][t] < NCLS) setbit(&MASK[q][CLS[q][t]], t);
    }
  }
  for (int c = 0; c < NCLS; c++) {
    CAP[c] = 0;
    for (int q = 0; q < N; q++) {
      int s = popc(&MASK[q][c]);
      if (s > CAP[c]) CAP[c] = s;
    }
    if (noCaps) CAP[c] = N;
  }
  for (int i = 0; i < N; i++) {
    int x = i % G, y = i / G, X = G - 1 - x, Y = G - 1 - y;
    int img[8][2] = {{x, y}, {X, y}, {x, Y}, {X, Y}, {y, x}, {Y, x}, {y, X}, {Y, X}};
    for (int t = 0; t < 8; t++) PERM[t][i] = img[t][1] * G + img[t][0];
  }
  // Count-only upper bound: at most one find per dig, and the remaining squares split into at
  // most five clue groups, none larger than the biggest such group any square on this board has.
  for (int n = 0; n <= MAXN; n++) UBN[D][n] = 0;
  for (int k = D - 1; k >= 0; k--) {
    static int g[MAXN + 1], h[MAXN + 1];
    for (int m = 0; m <= N; m++) g[m] = m <= CAP[0] ? UBN[k + 1][m] : NEG;
    for (int c = 1; c < NCLS; c++) {
      for (int m = 0; m <= N; m++) {
        int bestv = NEG;
        for (int s = 0; s <= CAP[c] && s <= m; s++)
          if (g[m - s] != NEG && g[m - s] + UBN[k + 1][s] > bestv) bestv = g[m - s] + UBN[k + 1][s];
        h[m] = bestv;
      }
      memcpy(g, h, sizeof g);
    }
    UBN[k][0] = 0;
    for (int n = 1; n <= N; n++) {
      int a = g[n - 1] == NEG ? NEG : P[k] + g[n - 1];
      int b = g[n];
      UBN[k][n] = a > b ? a : b;
      if (UBN[k][n] > n * P[k] || plainBound) UBN[k][n] = n * P[k];
    }
    for (int n = N + 1; n <= MAXN; n++) UBN[k][n] = UBN[k][N];
  }
}

typedef struct { int q, c; Set s; int val; } Task;
static Task *tasks;
static int nTasks, nextTask;

static void *worker(void *arg) {
  (void)arg;
  for (;;) {
    int i = __atomic_fetch_add(&nextTask, 1, __ATOMIC_RELAXED);
    if (i >= nTasks) break;
    tasks[i].val = solve(&tasks[i].s, 1);
  }
  return NULL;
}

static double now(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec + ts.tv_nsec * 1e-9;
}

int main(int argc, char **argv) {
  if (argc < 4) {
    fprintf(stderr, "usage: solve G D p0 .. p(D-1) [-threads T] [-cache L] [-memo K] [-fee F] [-roots] [-tielast] [-nocaps] [-plainbound]\n");
    return 1;
  }
  G = atoi(argv[1]);
  D = atoi(argv[2]);
  N = G * G;
  if (G < 2 || N > MAXN || D < 1 || D > 9 || argc < 3 + D) {
    fprintf(stderr, "bad size\n");
    return 1;
  }
  for (int k = 0; k < D; k++) P[k] = atoi(argv[3 + k]);
  P[D] = 0;
  for (int k = 0; k < D; k++)
    if (P[k] < P[k + 1] || P[k] < 0) {
      fprintf(stderr, "prize table must never increase along the digs\n");
      return 1;
    }
  int threads = 1, cacheLog = 24;
  memoMaxK = D - 3;
  for (int a = 3 + D; a < argc; a++) {
    if (!strcmp(argv[a], "-threads") && a + 1 < argc) threads = atoi(argv[++a]);
    else if (!strcmp(argv[a], "-cache") && a + 1 < argc) cacheLog = atoi(argv[++a]);
    else if (!strcmp(argv[a], "-memo") && a + 1 < argc) memoMaxK = atoi(argv[++a]);
    else if (!strcmp(argv[a], "-fee") && a + 1 < argc) FEE = atoi(argv[++a]);
    else if (!strcmp(argv[a], "-roots")) printRoots = 1;
    else if (!strcmp(argv[a], "-tielast")) tieLast = 1;
    else if (!strcmp(argv[a], "-nocaps")) noCaps = 1;
    else if (!strcmp(argv[a], "-plainbound")) plainBound = 1;
    else {
      fprintf(stderr, "unknown option %s\n", argv[a]);
      return 1;
    }
  }
  nBuckets = (1ULL << cacheLog) / WAYS;
  cache = calloc(nBuckets * WAYS, sizeof(Entry));
  locks = calloc(nBuckets, 1);
  if (!cache || !locks) {
    fprintf(stderr, "out of memory for cache\n");
    return 1;
  }
  buildTables();
  double t0 = now();

  // First digs: one square per symmetry class, each split into its clue groups as parallel tasks.
  int roots[MAXN], nRoots = 0;
  for (int q = 0; q < N; q++) {
    int minImg = q;
    for (int t = 1; t < 8; t++)
      if (PERM[t][q] < minImg) minImg = PERM[t][q];
    if (minImg == q) roots[nRoots++] = q;
  }
  tasks = calloc((size_t)nRoots * NCLS, sizeof(Task));
  nTasks = 0;
  for (int i = 0; i < nRoots; i++)
    for (int c = 0; c < NCLS; c++) {
      Set ch;
      andset(&ch, &FULL, &MASK[roots[i]][c]);
      if (!popc(&ch)) continue;
      tasks[nTasks].q = roots[i];
      tasks[nTasks].c = c;
      tasks[nTasks].s = ch;
      nTasks++;
    }
  // Biggest groups first so the slowest tasks start early.
  for (int a = 1; a < nTasks; a++)
    for (int b = a; b > 0 && popc(&tasks[b].s) > popc(&tasks[b - 1].s); b--) {
      Task t = tasks[b];
      tasks[b] = tasks[b - 1];
      tasks[b - 1] = t;
    }
  nextTask = 0;
  if (D == 1) {
    nTasks = 0;
  }
  pthread_t th[64];
  if (threads > 64) threads = 64;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, 64 << 20);
  for (int i = 0; i < threads; i++) pthread_create(&th[i], &attr, worker, NULL);
  for (int i = 0; i < threads; i++) pthread_join(th[i], NULL);

  int best = -1, bestRoot = -1;
  for (int i = 0; i < nRoots; i++) {
    int v = P[0];
    for (int j = 0; j < nTasks; j++)
      if (tasks[j].q == roots[i]) v += tasks[j].val;
    if (printRoots) printf("first dig (%d,%d): total %d = %.4f cUSDT\n", roots[i] % G, roots[i] / G, v, (double)v / N);
    if (v > best || (tieLast && v == best)) {
      best = v;
      bestRoot = roots[i];
    }
  }
  double t1 = now();

  // Policy walk from the best first dig.
  memset(found, 0, sizeof found);
  walkTotal = 0;
  found[0] = 1;
  walkTotal = P[0];
  for (int c = 0; c < NCLS; c++) {
    Set ch;
    andset(&ch, &FULL, &MASK[bestRoot][c]);
    walk(&ch, 1);
  }
  double t2 = now();

  printf("board %dx%d, %d digs, prizes", G, G, D);
  for (int k = 0; k < D; k++) printf(" %d", P[k]);
  printf(", fee %d\n", FEE);
  printf("optimal total over all %d treasure squares: %d\n", N, best);
  printf("optimal expected prize: %d/%d = %.6f cUSDT = %.3f%% of the fee\n", best, N, (double)best / N,
         100.0 * best / N / FEE);
  printf("best first dig: (%d,%d)\n", bestRoot % G, bestRoot / G);
  long long sumFound = 0;
  printf("found on dig 1..%d:", D);
  for (int k = 0; k < D; k++) {
    printf(" %lld", found[k]);
    sumFound += found[k];
  }
  printf("; not found within %d: %lld\n", D, N - sumFound);
  printf("policy walk re-adds the prizes to %lld (%s)\n", walkTotal, walkTotal == best ? "matches" : "MISMATCH");
  printf("nodes evaluated %lld, cache hits %lld, misses %lld\n", statNodes, statHits, statMiss);
  printf("solve %.1f s, walk %.1f s, threads %d\n", t1 - t0, t2 - t1, threads);
  return walkTotal == best ? 0 : 2;
}
