# What each action costs

Soodu runs on Ethereum Sepolia and asks Zama for encrypted math, so every action has two costs. One is
Zama compute, counted in homomorphic complexity units (HCU). The other is ordinary Sepolia gas. This page
lists both for every action, and says where each number comes from.

## Compute units and the two limits

Each encrypted operation a contract asks for has a fixed price in HCU, set by how much work it is for
Zama's coprocessors ([Zama docs: HCU][zama-hcu]). Zama's HCULimit contract meters every transaction
against two limits, and a transaction that goes over either one reverts:

- 20,000,000 HCU per transaction. This is the total of every encrypted operation in it.
- 5,000,000 HCU of depth per transaction. This is the most HCU along one chain of operations where each
  one needs the result of the one before, so they must run in order. Operations that do not depend on
  each other can run side by side.

Source: `npm run measure:gas` in `packages/contracts` (script `packages/contracts/scripts/live-gas.ts`)
finds HCULimit on Sepolia at `0xa10998783c8CF88D886Bc30307e631D6686F0A22` through the deployed
game's own Zama settings, and reads it at block 12,145,342 and at the latest block. `getMaxHCUPerTx`
returns 20,000,000 and `getMaxHCUDepthPerTx` returns 5,000,000.
`getGlobalHCUCapPerBlock` returns 281,474,976,710,655, the largest value it can hold, so no per-block
cap applies today.

## Compute per action

Source for every row: measured once per action on the Hardhat mock with the fhevm plugin's
`computeTransactionHCU` (`@fhevm/hardhat-plugin-v3` 0.13.1), whose own HCULimit enforces the same two
limits. Script `packages/contracts/scripts/measure-compute.ts`: `npm run measure:compute` in
`packages/contracts` prints every number in this section.

| Action | HCU | Share of 20,000,000 | Depth | Share of 5,000,000 |
| --- | ---: | ---: | ---: | ---: |
| `start`: cUSDT `confidentialTransferAndCall`, whole transaction | 1,495,160 | 7.48% | 738,000 | 14.76% |
| of which the game's hook, `onConfidentialTransferReceived` | 106,064 | 0.53% | n/a | n/a |
| `dig`, a miss | 1,604,226 | 8.02% | 698,032 | 13.96% |
| `dig`, a hit | 1,604,226 | 8.02% | 698,032 | 13.96% |
| `finish`, payout sent | 586,032 | 2.93% | 369,000 | 7.38% |
| `finish`, payout deferred | 0 | 0% | 0 | 0% |
| `claimPayout` | 586,032 | 2.93% | 369,000 | 7.38% |
| `requestReveal` | 0 | 0% | 0 | 0% |
| `confirmReveal` | 0 | 0% | 0 | 0% |
| `publish`, 0 digs | 0 | 0% | 0 | 0% |
| `publish`, 6 digs | 0 | 0% | 0 | 0% |
| `fund` | 586,064 | 2.93% | 531,032 | 10.62% |
| Outfitter `outfit` | 586,096 | 2.93% | 531,032 | 10.62% |
| Outfitter `fundBank` | 586,064 | 2.93% | 531,032 | 10.62% |

What the table shows:

- A dig is the heaviest action, at about 8% of the transaction limit and 14% of the depth limit. A hit
  and a miss cost exactly the same: six digs in one hunt, hits and misses mixed, gave one single
  (HCU, depth) pair. The cost of a dig says nothing about the square.
- Most of `start` is cUSDT's own work: the encrypted transfer, and the refund of any amount other than
  exactly 5 cUSDT. The game's hook (draw the treasure, check the fee, set up the hunt) is 106,064 of it.
  It was measured by calling the hook through the test token HookCaller, which adds one trivial 64-bit
  encrypt of its own, priced at 32 HCU: 106,096 for the call, minus 32. A paid start (5 cUSDT) and an
  unpaid one (4 cUSDT) cost the same.
- A deferred `finish` counts 0 because the refused payout is undone together with its compute.
  `claimPayout` later does the same work as a payout at finish.
- `requestReveal`, `confirmReveal` and `publish` change who may decrypt a value, or check Zama's
  signatures. None of them asks for encrypted math, so publishing 6 digs costs no more compute than
  publishing 0.
- `fund`, `outfit` and `fundBank` each wrap mock USDT into cUSDT, one encrypted mint. The very first
  deposit into a brand-new token is cheaper (217,128 on the mock) because there is no supply yet to add
  to. On Sepolia cUSDT already has holders, so the row above is the one that applies.
- A paid hunt (start, six digs, finish) asks for 11,706,548 HCU in all, over 8 transactions. Each
  transaction is metered on its own.

What this does not cover: the mock prices each operation from the price table in Zama's fhevm
repository. We have not compared that table with Sepolia's meter operation by operation. The two limits
above were read from Sepolia itself.

## Gas on Sepolia

Source for every row: `gasUsed` and the price paid, from each transaction's receipt on Sepolia, read again
on 16 November 2026 by `npm run measure:gas` in `packages/contracts` (script
`packages/contracts/scripts/live-gas.ts`). It finds each transaction from the addresses in
`packages/contracts/deployments/sepolia.json` and the contracts' own events, and needs no key. The
hunt is hunt 2, played from a plain wallet by `npm run prove-it` and `npm run prove-reveal`.

| Action | Gas used | Price paid | Transaction |
| --- | ---: | ---: | --- |
| Outfitter `outfit` | 950,626 | 25 wei | [tx][outfit] |
| `start` | 3,473,009 | 25 wei | [tx][start] |
| `dig`, each of six | 1,674,206 to 1,674,230 | 23 to 25 wei | [1][dig1] [2][dig2] [3][dig3] [4][dig4] [5][dig5] [6][dig6] |
| `finish` | 1,053,190 | 23 wei | [tx][finish] |
| `requestReveal` | 178,828 | 20 wei | [tx][request] |
| `confirmReveal` | 384,174 | 20 wei | [tx][confirm] |
| `publish`, 6 digs | 1,759,111 | 20 wei | [tx][publish] |
| `claimPayout` | not run on Sepolia | | no payout has been deferred there |
| `fund` | not run on its own | | `fundBank` calls it |
| Outfitter `fundBank`, first deposit | 1,078,276 | 17 wei | [tx][bank1] |
| Outfitter `fundBank`, the next nine | 874,330 to 874,334 | 17 wei | [2][bank2] [3][bank3] [4][bank4] [5][bank5] [6][bank6] [7][bank7] [8][bank8] [9][bank9] [10][bank10] |
| deploy `SoloHunt` | 21,734,776 | 17 wei | [tx][deploy-game] |
| deploy `Outfitter` | 2,818,656 | 17 wei | [tx][deploy-outfitter] |

With a Privy smart wallet and Privy paying the gas (hunt 1), the same nine steps went out as bundle
transactions: `outfit` 1,111,363 ([tx][p-outfit]), `start` 3,732,197 ([tx][p-start]), each dig 1,835,409
to 1,835,445 ([1][p-dig1] [2][p-dig2] [3][p-dig3] [4][p-dig4] [5][p-dig5] [6][p-dig6]) and `finish`
1,213,980 ([tx][p-finish]). That is 17,070,114 gas, about 10% more than the plain wallet, for the
EntryPoint and the smart wallet's own checks. Privy's bundler paid 100,000,016 wei per gas, 0.0017 Sepolia
ETH in all, and the player's wallet held 0 ETH before and after (`npm run measure:gas`: the bundles'
receipts and calldata, and the wallet's balance at the block before the first bundle and at the last).

Sepolia runs Amsterdam gas rules, which charge far more for writing new state than the earlier Cancun
rules: the same live cUSDT transfer to a new holder uses 1,114,130 gas under Amsterdam and 396,670 under
Cancun, about 2.8 times (checked 15 November 2026, recorded at `SEPOLIA_RULES` in
`packages/contracts-forge/test/Fork.t.sol`). Gas measured on a local Hardhat chain is therefore far below
Sepolia's, and every gas number on this page comes from a Sepolia receipt.

## After Zama's upgrade of 18 November 2026

The table above is hunt 2, played on 16 November. Two days later Zama upgraded its compute meter on Sepolia
(HCULimit, block 12,160,240), and every call that asks for encrypted math has cost a little more since, for every
contract on Sepolia. Hunt 24, played on 23 November by `npm run prove-it`: `start` used 3,479,519 gas
([tx](https://sepolia.etherscan.io/tx/0x393219d5e2d7426a7f1ad2e9ef524a85e79464eeead47048957544c2ea07fdbd)), each dig 1,682,633 to 1,682,657 ([first dig](https://sepolia.etherscan.io/tx/0x1fd97ce790650cd4ebc93657a83e594a677e007fa846423c599282305aab8dcd)) and `finish` 1,056,414
([tx](https://sepolia.etherscan.io/tx/0x4685eb08eb201d771a3aa063e8135373338ccba31d128babf8263f32503326bf)). That is 0.2% to 0.5% more than hunt 2. A hit and a miss still cost exactly the same:
in hunt 24, digs 1 to 3 missed and dig 4 hit, and all four ran the same execution gas. The reveal steps ask for no
encrypted math and did not change. Source: the receipts linked here, and the comparison in
`security/results/c6-1-shape.log`, which lists every start, dig and finish on both sides of the upgrade.

## Why finish asks for a 3.14M to 3.18M gas limit and pays for 1.05M

`finish` sends the winnings with one cUSDT transfer and gives that call exactly `PAYOUT_GAS`, 3,000,000
gas. A transfer to a new holder uses 1,117,450 gas on a Sepolia fork under Amsterdam rules
(`test_paidStartAndFinishOnRealToken` in `packages/contracts-forge/test/Fork.t.sol`), so the budget is
about 2.7 times what the payout needs today. That leaves room for a cUSDT upgrade or a repricing.

Before the call, `finish` checks that at least 3,000,000 + 3,000,000 / 63 + 10,000 = 3,057,619 gas is
left, and reverts with `PayoutOutOfGas` if not (`SoloHunt.finish`). The 1/63 part covers Ethereum's
rule that a call can pass on only 63/64 of the gas left. Without this floor, anyone allowed to finish a
hunt could send too little gas, make the payout fail, and push the winner onto the slower `claimPayout`
path.

Add the work before that check and the transaction's own base cost, and the gas limit `finish` needs
lands just above 3.14M. On a Sepolia fork the lowest call limit that succeeds is 3,141,000
(`test_finishGasBoundaryOnRealToken` in the same file). On Sepolia, viem's own estimate set 3,180,012
([tx][finish]) and Privy's set a call limit of 4,187,212 ([tx][p-finish]), both with no limit set by
hand. The plain-wallet transaction then used 1,053,190 gas. Ethereum charges only for gas used, so the
player pays for about 1.05M and the rest of the limit is never spent.

## One whole hunt

A hunt from free test money to payout is nine transactions: `outfit`, `start`, six digs and `finish`. On
Sepolia they used 15,522,181 gas at 23 to 25 wei per gas: 374,228,583 wei in all, or 0.00000000037 ETH.
Revealing the treasure and publishing the hunt add three transactions and 2,322,113 gas (46,442,260 wei
at 20 wei), for 17,844,294 gas over twelve. Sepolia ETH is free test money. The price moves with demand:
the deploy at block 12,141,395 paid 17 wei. Source: the totals `npm run measure:gas` prints, summed from
the receipts above.

[zama-hcu]: https://docs.zama.org/protocol/solidity-guides/development-guide/hcu
[outfit]: https://sepolia.etherscan.io/tx/0xce2641859636aeeec0564c9bddaef14e2c04238a9eab316e7a6e582b526aaacf
[start]: https://sepolia.etherscan.io/tx/0x7f959817aeb2b6409b5145cef1dd0631c07c800de072a49073525289588717b8
[dig1]: https://sepolia.etherscan.io/tx/0xa7af7ba5f83febbbf7af06eb683a177d8a98b3605878889a6bdff88dc1922f33
[dig2]: https://sepolia.etherscan.io/tx/0x934fb0037892836e152725e62af99e4ccf19f557ca61eefbec68cb70a3d16f88
[dig3]: https://sepolia.etherscan.io/tx/0xe4836c99cf640f922f59b3b96674527075485db75fd08f7a38f2a22b8e15746e
[dig4]: https://sepolia.etherscan.io/tx/0x500bff843a3e616304a790815147882ec423b0476ad734d905af06805d91fb9d
[dig5]: https://sepolia.etherscan.io/tx/0xa71aac3bec41f22016e42037a560fd09d84621a48f5dcfb3d8dd28900dc1802b
[dig6]: https://sepolia.etherscan.io/tx/0xacbf73327376131a0cd7044fe711de19e2bff0ea04bb5e2b57bd2f1794e1df03
[finish]: https://sepolia.etherscan.io/tx/0x20fbfd30bcd03c70e9aaaea5d18cbebaeb559312c931051d33824385b4681006
[request]: https://sepolia.etherscan.io/tx/0xe09ef3ae99e6c60aa786f3fcf7310484e4ddf93c511cdbb9098a4629338518bf
[confirm]: https://sepolia.etherscan.io/tx/0x18a99a4b7702490bb853a735be3909e168d4dd9df40755d029468602d34f5a03
[publish]: https://sepolia.etherscan.io/tx/0xf56cacc3086804a88f6e4fa0b6a636fb81d67ea6ed0f70ffc6d7d25275a2a661
[bank1]: https://sepolia.etherscan.io/tx/0xdbffb13ede0afeffe88916dbbc7ba98028dbb330897346c8acaec10eafc06ef8
[bank2]: https://sepolia.etherscan.io/tx/0xb6384dbfd1b28220b2defca89fce66a32af8fe7a3c22150129884a49c366372a
[bank3]: https://sepolia.etherscan.io/tx/0x637cc87dfdc60d6aa445cc59fdf9491191faf6b71821bff0c69694f09d538954
[bank4]: https://sepolia.etherscan.io/tx/0x9cd17ef686927804f55a9a019893647d414e077a56d689770a77bf0fe7bd2224
[bank5]: https://sepolia.etherscan.io/tx/0x3461e2f6766aca3cd43fe811de5818e4a2777ba4394ba8fce3f52920f6647e2c
[bank6]: https://sepolia.etherscan.io/tx/0x79d51687bef366135884d93509501f9986ad285b60b6971c1580b233560621e3
[bank7]: https://sepolia.etherscan.io/tx/0x9270302617391f75781f2f8573d2bb0eab023814b09745e9cf3b833037aa3472
[bank8]: https://sepolia.etherscan.io/tx/0xf3320ae09287fe4caed430fc187579f68bb4e5a444bcc2d4307281fe4449c236
[bank9]: https://sepolia.etherscan.io/tx/0xcd839e1a723e6fc262c0b8b7a48b10562df04e87042261523bc1af928ec3e25b
[bank10]: https://sepolia.etherscan.io/tx/0x995d67f9b1c7d167c794e6bcaeb19a5f3d5d2d5b503a1d6cb0ef41ffe86e3212
[deploy-game]: https://sepolia.etherscan.io/tx/0x39d6775bb3b99170d8003ed59c8496bfcf666e87ddf815807680304abdd50e6f
[deploy-outfitter]: https://sepolia.etherscan.io/tx/0x7b42c946f5f290c9e2efa505c17d8e935b385576e96f052f3580655789a11225
[p-outfit]: https://sepolia.etherscan.io/tx/0xd89e7e3d9d9ae1ee2c8040945b9acfa7512f95c0aba083e193a92a6cb156207e
[p-start]: https://sepolia.etherscan.io/tx/0x77e99d9954c7c20dae4a71a222b5f8fd810dbbf37c9c5483f5995f5d7dc52608
[p-dig1]: https://sepolia.etherscan.io/tx/0xd7aee42701c354f59ee4d63eb3f7bedaad413863f05e3338fb64d4dcb71dde2d
[p-dig2]: https://sepolia.etherscan.io/tx/0x3d0c0503c9911c90758e00e8ffb40e414ecef410f2658be19fa95e8242a66bcb
[p-dig3]: https://sepolia.etherscan.io/tx/0xcdb3bf5b19d4db737b8077afec46b533135fbd46af73e76f2b945bf8e584e20f
[p-dig4]: https://sepolia.etherscan.io/tx/0x75512c66ee3a9223763fb5e739c03c21f213e8e8d372e613a33a1687e8138a92
[p-dig5]: https://sepolia.etherscan.io/tx/0xd0fd214bf7a6dde49fbd33b586439ca52f45abc343b113d58c292cbcb57ab68c
[p-dig6]: https://sepolia.etherscan.io/tx/0x0b11428db60e7b6d37074e08fe394cc7ec753e446691ddb2676724127d7b451f
[p-finish]: https://sepolia.etherscan.io/tx/0x8f5bc18ca786222d8cb1db51ca313d2ae834c650f1cdacfda1a7b358723d6905
