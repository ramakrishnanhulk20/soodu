# The odds, computed

Soodu is a game against a bank, and the docs say what the bank keeps: a perfect player gets back 94.69% of the
fee, so the house edge is at least 5.3%. This folder is where that number comes from. It re-runs in about half a
minute.

## What is here

| File | What it does |
| --- | --- |
| `solve.c` | The exact value of the game under best play: an expectimax over every adaptive digging strategy, in whole numbers, for all 256 treasure squares |
| `brute.mjs` | The same value straight from the definition, with no pruning and no shortcuts. Too slow for the real board; used to check `solve.c` on small ones |
| `check.sh` | Runs both on 18 small boards and prize tables, with one thread and with eight, and compares the answers |
| `players.mjs` | Two simple players that ignore the prizes, for comparison |
| `run.sh` | Builds, checks, and prints everything below |

## Run it

You need `gcc` and Node.

```bash
bash tools/odds/run.sh
```

The line that matters:

```text
board 16x16, 6 digs, prizes 100 25 10 6 3 1, fee 5
optimal total over all 256 treasure squares: 1212
optimal expected prize: 1212/256 = 4.734375 cUSDT = 94.688% of the fee
found on dig 1..6: 1 5 19 65 121 44; not found within 6: 1
```

Best play wins 1,212 cUSDT in total across the 256 possible treasures, which is 4.734375 cUSDT a hunt for a
5 cUSDT fee. The two simple players get back less:

```text
careful: found on dig 1..6 (out of 256 treasures): 1, 4, 17, 68, 116, 47; not found within six: 3
  prizes 100,25,10,6,3,1: average back per hunt 4.582 cUSDT on a 5 cUSDT entry = 91.6%
sensible: found on dig 1..6 (out of 256 treasures): 1, 5, 18, 48, 71, 65; not found within six: 48
  prizes 100,25,10,6,3,1: average back per hunt 3.793 cUSDT on a 5 cUSDT entry = 75.9%
```

## What this does and does not show

It shows that no strategy returns more than 94.688% on these rules, given that every treasure square is equally
likely. The clue rule in `solve.c` and `brute.mjs` is the contract's: distance 0 is a find, then 1, up to 3,
up to 6, up to 10, and beyond.

It does not show that the treasure really is uniform. That rests on Zama's encrypted random generator, which is
one of the assumptions listed in the threat model.
