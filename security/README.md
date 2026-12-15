# Soodu security self-audit

Attack scripts against Soodu's own three contracts on Sepolia: the solo game, `SoloHunt`, the shared island,
`SharedIsland`, and the test-money helper, `Outfitter`. This is a self-audit, run by the team on its own
deployment. It is not an independent audit.

Each script takes one claim from the threat model (`docs/security/threat-model.md`, section C), tries to break
it, and prints what happened. A line starts with one of four words:

- `REFUSED`: an attack that failed the way it should.
- `HELD`: a check that passed.
- `SUCCEEDED`: an attack that worked, or a check that failed. That is a finding.
- `NOT TESTED`: something the script could not test, with the reason.

The last line of every script is its verdict: `REFUSED as expected`, `HELD as expected`, or `ATTACK SUCCEEDED`.
The full output of the last run of each script is in `results/<script>.log`, and `results/summary.log` lists
every verdict. Where a script was run more than once, an earlier run is kept beside it as
`results/<script>.run1.log`. Each of those earlier runs ended `ATTACK SUCCEEDED` because of a wrong
expectation in the script or its fork test, not because an attack worked: the call it flagged had reverted,
or the test had tripped over itself. The script was corrected and run again. The two from 23 November 2026 are
of that kind: the shape check had compared gas across an upgrade of Zama's own compute meter (18 November, block
12,160,240), which changed the cost of every encrypted operation for everyone, hit and miss alike, and had compared a finish
sent by a hunt's player with one sent by someone else after the dig window, which runs one more check; and the payout
check had expected a hunt reused from an earlier run to still be at its Finished stage, when it had since been
revealed. So are the two from 6 and 7 December 2026. The input check (`c1-3-inputs.run2.log`) changes one bit
of a signature in a valid proof and expects one of a list of refusals. It listed `InvalidSigner`, for a changed
signature that still recovers some address, and not `ECDSAInvalidSignature`, for one that recovers none; which
of the two a run meets depends on that run's fresh signature. The stage-order check
(`c4-2-transitions.run1.log`) repeated the payout check's mistake: it expected a hunt reused from an earlier
run to still be finished and unrevealed, when a later script had revealed it on 23 November. The first now
lists every refusal the signature library can give, and the second picks a hunt that is really at the stage
it tests.

The last run of 35 of the 37 scripts was on 6 and 7 December 2026, in two sittings: seven on the evening of
the 6th (UTC) and the rest early on the 7th. `i1-1-sealed.ts` and `i2-settle.ts` each play the island's open
round for real, and the second wins it and takes its pot, so their saved outputs are from 25 November 2026,
against the same deployed contract.

## What it attacks, and what it never touches

- Only the three contracts in `packages/contracts/deployments/sepolia.json`, on Sepolia (chain id 11155111).
  Every script reads the chain id from the RPC first and stops if it is anything else.
- It signs with one wallet, a Sepolia-only key named `SECURITY_TESTNET_KEY`. No other key is read.
- It sends transactions only to the game, the island and the Outfitter, plus the one call any player makes
  to Zama's cUSDT to start a hunt or buy a book. The list is in `attacks/lib/scope.ts`; anything else stops
  the run.
- It uses Zama's relayer only through the Zama SDK, the way a player's browser does: to encrypt a dig, to
  open the wallet's own clues and balance, and to read values the game has made public. It does not send
  hand-made requests to the relayer.
- It never deploys anything. Attacks that need an attacker contract run in a local fork of Sepolia: a local
  EVM that reads Sepolia's state and changes nothing on the chain. Those contracts are in `contracts/`.

## Run it

You need Node 26, Foundry (`forge`), and a Sepolia wallet with a little test ETH (0.001 is plenty).

1. Put these in the `.env` at the repository root (copy `.env.example` there to `.env`):
   `SECURITY_TESTNET_KEY`, `SECURITY_TESTNET_ADDRESS`, and optionally `SEPOLIA_RPC_URL`.
2. `cd security && npm install`
3. `npm run attack:all` runs every script in order. It waits out one reveal delay (96 blocks, about 20
   minutes), so a full run takes about an hour. Two of the island's scripts play its open round with your
   wallet, and `i2-settle.ts` wins it and takes its pot. That is the game working as written.
4. `npm run attack -- c1-3-inputs` runs one script by name.
5. `npm run attack -- check-results` reads every saved output for the wallet key and the RPC endpoint and
   rewrites `results/summary.log`. A full run ends with it.

The wallet plays a handful of test hunts of its own. They are recorded in `results/journal.json` with every
transaction hash, so a second run reuses them instead of starting new ones.

## The scripts

| Claim | Script | Where it runs |
| --- | --- | --- |
| before anything | `recon.ts`: the live bytecode equals this repository's source | live, read only |
| C1.1 | `c1-1-sealed.ts` | live |
| C1.2 | `c1-2-no-lend.ts` | fork, with a real input proof |
| C1.3 | `c1-3-inputs.ts` | live, read only |
| C1.4 | `c1-4-treasure-once.ts` | live, read only |
| C1.5 | `c1-5-reveal-delay.ts` | live, and fork for the constructor |
| C1.6 | `c1-6-treasure-draw.ts` | live, read only |
| C2.1 | `c2-1-clue-rule.ts` | fork for all 65,536 pairs, live for revealed hunts |
| C2.2 | `c2-2-no-wrap.ts` | fork and live |
| C2.3 | `c2-3-every-byte-valid.ts` | live, read only, and fork |
| C3.1 | `c3-1-solvency.ts` | live, read only |
| C3.2 | `c3-2-deposits.ts` | live, read only |
| C3.3 | `c3-3-payout.ts` | live, and fork for the attacker contracts |
| C3.4 | `c3-4-winnings-once.ts` | live |
| C3.5 | `c3-5-fee-iff-paid.ts` | live |
| C3.6 | `c3-6-genuine-callback.ts` | live, read only, and fork |
| C3.7 | `c3-7-owner.ts` | live, read only, and fork |
| C3.8 | `c3-8-reentry.ts` | fork, with a hostile token |
| C3.9 | `c3-9-no-origin.ts` | live, read only |
| C4.1 | `c4-1-zero-stage.ts` | live, read only |
| C4.2 | `c4-2-transitions.ts` | live, and fork for exact blocks |
| C4.3 | `c4-3-zero-dig.ts` | live |
| C4.4 | `c4-4-confirm-reveal.ts` | live |
| C5.1 | `c5-1-compute.ts` | fork |
| C5.2 | `c5-2-bounded-loop.ts` | live |
| C5.3 | `c5-3-capacity.ts` | live, and fork for a full bank |
| C5.4 | `c5-4-shared-meter.ts` | fork |
| C6.1 | `c6-1-shape.ts` | live, read only |
| C6.2 | `c6-2-padding.ts` | live, read only |
| C9.3 | `c9-3-unpaid-proof.ts` | live |
| C10.1 | `c10-1-outfitter.ts` | live |
| I1.1, I1.2, I1.3, I1.5 | `i1-1-sealed.ts`: the wallet as a rival, with a free book of its own | live |
| I2.1 to I2.4, I3.3, I5.1 | `i2-settle.ts`: the wallet wins a round, then attacks its own payout | live |
| I3.5, I3.6 | `i3-5-owner.ts` | live, read only |
| I4.1 to I4.3 | `i4-1-transitions.ts` | live, read only |
| C6.1 on the island | `i6-1-shape.ts` | live, read only |

The I lines are the shared island's part of the threat model (part two). `recon.ts` checks the island's live
bytecode and its functions the same way it checks the game's.

What the island's scripts leave to other suites, and why:

- I1.4, a player contract trying to use island values inside its own entry transaction. Shown on Zama's real
  access list by a fork test, `test_playerContractGetsNothingInsideItsEntryTransaction` in
  `packages/contracts-forge/test/IslandFork.t.sol`, and with a dig as well on the local stack
  (`packages/contracts/test/SharedIsland.unit.ts`, section 5).
- I3.1, conservation. An outsider cannot open the island's own cUSDT balance, so on Sepolia a script can only
  show that the pot paid is the pot shown, which `i2-settle.ts` does. The full rule (balance equals open pot
  plus next pot plus unpaid pots, after every move) is checked on the local stack by the invariant suite,
  `IslandInvariant.t.sol`, over 25,600 random calls.
- A deferred payout. It needs a winner on cUSDT's deny list, which only Zama can set. Shown with a blocking
  test token on the local stack, and on a fork for the gas and compute budgets that could force one.
- `sponsor`. The security wallet is not allowed to send it, so no attack script here sends one.
  Shown on Zama's real cUSDT by a fork test, `test_sponsorOnTheRealToken` in `IslandFork.t.sol`, and with
  the amounts opened on the local stack (`SharedIsland.unit.ts`, section 12). The one deposit on Sepolia,
  100 cUSDT into round 5 on 6 December 2026, came from the deployer through
  `npm run sponsor:island -- 100 --check --deployer` in `packages/contracts`, which had Zama open the pot
  before and after: 5 cUSDT, then 105.
- The gas a settle needs. `i2-settle.ts` shows a live settle landing; it does not search for the lowest
  limit. A fork test does, with the proof of a round won on Sepolia replayed through Zama's real signature
  check: `test_settleGasBoundaryWithARealProof`, about 4.71M handed to `settle`, which is about 4.74M as
  a transaction's gas limit.

The first run of `i6-1-shape.ts`, kept as `results/i6-1-shape.run1.log`, ended `ATTACK SUCCEEDED` on a
wrong expectation: it compared the first entry the island ever received with a later one. cUSDT logs one
more step when it creates a balance than when it adds to one, and whether an address held cUSDT before is
public. The script now compares entries from the same public state.

C7, C8 and the rest of C9 are about the website and its server. They are not covered here.

## What a fork can and cannot show

A fork has Zama's real contracts but none of Zama's off-chain machines, so nothing encrypted can be opened
there. A fork test shows who is allowed to use which encrypted value, which calls revert, what is emitted
and what it costs. Clear values (clues, balances, the treasure) are only ever checked on the live chain.
