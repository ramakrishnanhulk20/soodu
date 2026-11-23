// C3.3: a hunt pays out at most once, always to its stored player whoever calls finish, and only a
// prize-table value or zero. A caller cannot force the payout to be deferred by giving the call too little
// gas, nor by using up Zama's compute meter first.
// How it could fail: a finish that closes the hunt while the payment inside it fails, which would leave an
// honest winner unpaid until someone claims, and would mark who won.
// Live: the security wallet sends finish on its own paid hunt with too little gas three times (each must be
// mined as a revert and leave the hunt live), then finishes it properly and opens its own balance. Then the
// same hunt is attacked again by eth_call. The compute-meter attacks need an attacker contract, so they run
// on a local fork of Sepolia against the real deployed game (security/contracts/C3_Money.t.sol).
import { type Address, isAddressEqual } from "viem";
import { cusdtAbi } from "./lib/chain.js";
import { ensureFinished, ensureHunt, openBalances, openCampaign, starvedFinish } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { HIT, huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.3", "c3-3-payout", "one payout, to the stored player, that no caller can force to be deferred");
const cusdt = (units: bigint): string => (Number(units) / 1e6).toString();

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi, wallet } = chain;
  const entry = await ensureHunt(c, "P5", { digs: 6 });
  const huntId = BigInt(entry.huntId);
  const payoutGas = await chain.read<bigint>(scope.game, gameAbi, "PAYOUT_GAS");
  const floor = payoutGas + payoutGas / 63n + 10_000n;
  attack.note(`target: the wallet's own paid hunt ${huntId}; finish hands cUSDT exactly ${payoutGas} gas and needs ${floor} left when it checks`);

  if (!entry.finish) {
    // 2,000,000 is the telling one: the payment itself needs about 1,030,000, so it would fit, and a
    // contract that only checked afterwards could be starved several calls deep. The fixed budget refuses it.
    for (const gas of [100_000n, 2_000_000n, floor - 10_000n]) {
      const result = await starvedFinish(c, entry, gas);
      const state = await huntOf(chain, huntId);
      if (result.status === "reverted" && state.stage === "Live" && !state.payoutPending) {
        attack.refused(`a finish sent with a gas limit of ${gas}`, `mined as a revert (${result.reason}); the hunt is still live and nothing is pending`, attack.tx("tx", result.tx));
      } else {
        attack.succeeded(`a finish sent with a gas limit of ${gas} was mined ${result.status}; stage ${state.stage}, payout pending ${state.payoutPending}`, attack.tx("tx", result.tx));
      }
      if (entry.finish) break;
    }
  } else {
    for (const s of entry.starved) attack.refused(`a finish sent with a gas limit of ${s.gasLimit} (earlier run)`, `mined as a revert (${s.reason})`, attack.tx("tx", s.tx));
  }

  const stranger = chain.throwaway().account.address;
  if (!entry.finish) {
    attack.expectRevert("a stranger finishing the wallet's live hunt before its dig deadline", await chain.call(stranger, { address: scope.game, abi: gameAbi, functionName: "finish", args: [huntId] }), ["NotYetFinishable"]);
    attack.expectRevert("the owner finishing the wallet's live hunt before its dig deadline", await chain.call(scope.deployer, { address: scope.game, abi: gameAbi, functionName: "finish", args: [huntId] }), ["NotYetFinishable"]);
  }
  await ensureFinished(c, entry);
  const finish = entry.finish!;
  const receipt = await chain.publicClient.getTransactionReceipt({ hash: finish.tx });
  const finished = chain.events(receipt, scope.game, gameAbi, "HuntFinished");
  attack.check(
    finished.length === 1 && isAddressEqual(finished[0]!.player as Address, wallet.address) && finished[0]!.payoutDeferred === false,
    "the proper finish emitted one HuntFinished naming the stored player, payout not deferred",
    `${attack.tx("finish", finish.tx)}, gas used ${finish.gasUsed} of a limit of ${finish.gasLimit} the node estimated`,
  );
  const moves = chain.events(receipt, scope.cusdt, cusdtAbi, "ConfidentialTransfer");
  attack.check(
    moves.length === 1 && isAddressEqual(moves[0]!.from as Address, scope.game) && isAddressEqual(moves[0]!.to as Address, wallet.address),
    "the finish made exactly one cUSDT transfer, from the game to the stored player",
    `${moves.length} ConfidentialTransfer events`,
  );

  // Only a prize-table value or zero: the wallet opens its own balance before and after.
  const [before, after] = await openBalances(c, [entry.balanceHandles.afterStart, entry.balanceHandles.afterFinish!]);
  const hitIndex = entry.digs.findIndex((d) => d.clue === HIT);
  const prize = hitIndex >= 0 ? await chain.read<bigint>(scope.game, gameAbi, "prizeForDig", [BigInt(hitIndex)]) : 0n;
  const rule = hitIndex >= 0 ? `prizeForDig(${hitIndex}) = ${cusdt(prize)} cUSDT, the first hit was dig ${hitIndex + 1}` : "0, no dig hit";
  attack.check(after! - before! === prize, `the wallet's decrypted balance rose by exactly ${rule}`, `${cusdt(before!)} to ${cusdt(after!)}`);

  // Paid twice?
  for (const [who, from] of [["the player", wallet.address], ["a stranger", stranger], ["the owner", scope.deployer]] as const) {
    attack.expectRevert(`a second finish by ${who}`, await chain.call(from, { address: scope.game, abi: gameAbi, functionName: "finish", args: [huntId] }), ["NotLive"]);
    attack.expectRevert(`a claimPayout by ${who} when nothing was deferred`, await chain.call(from, { address: scope.game, abi: gameAbi, functionName: "claimPayout", args: [huntId] }), ["NoPayoutPending"]);
  }
  const state = await huntOf(chain, huntId);
  // On a later run the same hunt has usually been revealed since, so any stage past Live counts as closed.
  attack.check(state.stage !== "None" && state.stage !== "Live" && !state.payoutPending, `the hunt is closed (stage ${state.stage}) with no payout pending`);

  console.log("");
  await runFork(attack, c, "C3_3_Payout", {
    test_C3_3_strangerFinishPaysTheStoredPlayerOnce: "a stranger finishing one block before the dig deadline, then at the deadline trying to be paid instead of the player, then finishing and claiming again",
    test_C3_3_noGasLimitForcesADeferral: "a stranger's finish at every gas limit from 30,000 up in steps of 1,000: none closes the hunt with the payout deferred",
    test_C3_3_burningTheComputeTotalNeverDefers: "a stranger contract that spends Zama's per-transaction compute total and then finishes in the same transaction",
    test_C3_3_deepeningABalanceNeverDefers: "a stranger contract that makes the bank's or the player's cUSDT balance as deep as Zama's depth cap allows and then finishes in the same transaction (243 shapes)",
    test_C3_3_theDeepRefusalIsTheDepthCap: "HELD the refusal in that attack comes from Zama's depth cap: with that cap lifted on the fork the same transaction pays",
    test_C3_3_tokenRefusalDefersAndTheClaimPaysThePlayerOnce: "being paid twice, or as the caller, after the token refused the payout at finish: the claim pays the stored player once",
  }, { isolate: true });
  attack.note("what this does not cover: a deny-listed or paused token on the live chain (only Zama can do that), and a block-wide compute cap (Zama has none set on Sepolia).");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
