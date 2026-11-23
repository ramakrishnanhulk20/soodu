#!/usr/bin/env bash
# Builds the solver, checks it against brute force on small boards, then prints the exact return of the
# live game under best play, and the return of two simple players.
set -e
cd "$(dirname "$0")"
gcc -O3 -o solve solve.c -lpthread
bash check.sh
echo "== the live game: 16x16, six digs, prizes 100 25 10 6 3 1, exact best play"
./solve 16 6 100 25 10 6 3 1
echo "== the same answer from a looser pruning bound"
./solve 16 6 100 25 10 6 3 1 -nocaps | grep -E "optimal total"
echo "== two simple players on the same rules"
node players.mjs
