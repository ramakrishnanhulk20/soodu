#!/usr/bin/env bash
# Compares solve against brute.mjs on small boards, many digs counts and prize tables,
# with one thread and with several, and with a tiny cache so evictions happen.
cd "$(dirname "$0")"
fail=0
run() {
  local g=$1 d=$2; shift 2
  local want got1 got2
  want=$(node --max-old-space-size=3000 brute.mjs "$g" "$d" "$@" | sed -E 's/.*total ([0-9]+) over.*/\1/')
  got1=$(./solve "$g" "$d" "$@" -cache 20 | sed -nE 's/^optimal total over all [0-9]+ treasure squares: ([0-9]+)$/\1/p')
  got2=$(./solve "$g" "$d" "$@" -cache 8 -threads 8 | sed -nE 's/^optimal total over all [0-9]+ treasure squares: ([0-9]+)$/\1/p')
  if [ "$want" = "$got1" ] && [ "$want" = "$got2" ]; then
    echo "ok    ${g}x${g} digs=$d prizes=$* total=$want"
  else
    echo "FAIL  ${g}x${g} digs=$d prizes=$* brute=$want solve=$got1 solve8threads=$got2"
    fail=1
  fi
}
run 6 3 100 25 10
run 6 3 1 1 1
run 6 4 100 25 10 6
run 6 5 100 25 10 6 3
run 6 6 100 25 10 6 3 1
run 6 6 1 1 1 1 1 1
run 7 6 100 25 10 6 3 1
run 7 6 10 9 8 7 6 5
run 8 6 100 25 10 6 3 1
run 8 6 100 20 8 5 3 1
run 8 6 100 30 12 6 3 2
run 8 6 1 1 1 1 1 1
run 8 6 100 100 1 1 1 1
run 8 6 5 5 5 1 1 1
run 8 6 100 25 10 0 0 0
run 8 5 100 25 10 6 3
run 9 5 100 25 10 6 3
run 9 6 100 25 10 6 3 1
exit $fail
