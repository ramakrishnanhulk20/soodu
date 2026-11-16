// C5.3: when capacity runs out, start reverts with a named error, and spent capacity can always be
// replaced: nothing caps the lifetime number of hunts or deposits.
// How it could fail: a way to leave the bank full for good, so nobody can ever start again on a contract
// that cannot be changed. Also asked: what does it cost an attacker to use cover up, against what it costs
// anyone to put it back? Live: the real top-up and the real unpaid start and finish this wallet sent give
// the gas figures, and an eth_call shows what a start needs. The full-bank case needs the bank to be full,
// which this audit will not do to the live game, so it runs on a local fork.
import { type Hex, toHex } from "viem";
import { cusdtAbi } from "./lib/chain.js";
import { ensureHunt, openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C5.3", "c5-3-capacity", "a full bank says so, and anyone can reopen it");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  const [capacity, huntCount, deposits, maxPrize] = await Promise.all([
    chain.read<bigint>(scope.game, gameAbi, "capacityLeft"),
    chain.read<bigint>(scope.game, gameAbi, "huntCount"),
    chain.read<bigint>(scope.game, gameAbi, "depositsTotal"),
    chain.read<bigint>(scope.game, gameAbi, "MAX_PRIZE"),
  ]);
  attack.check(capacity === deposits / maxPrize - huntCount, `capacityLeft is deposits / largest prize - hunts started: ${capacity} hunts can still start`, `deposits ${deposits}, hunts ${huntCount}`);

  // What a start needs: nothing. A fresh address that never held cUSDT, sending a zero handle and no proof.
  const nobody = chain.throwaway().account.address;
  const zero: Hex = toHex(0, { size: 32 });
  const bare = await chain.call(nobody, { address: scope.cusdt, abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [scope.game, zero, "0x", "0x"] });
  if (bare.reverted) {
    attack.note(`a start from an address that never held cUSDT, with no encryption at all, would revert (${bare.detail}): a start needs a cUSDT balance first`);
  } else {
    attack.note(`a start from a fresh address (${nobody}) that never held cUSDT, sending a zero handle and no proof, would go through (eth_call, not sent). So using up one hunt of cover needs no money, no outfit and no request to Zama's relayer: only gas.`);
  }

  // The real cost, from the wallet's own transactions.
  const unpaid = await ensureHunt(c, "U0", { finished: true });
  const startGas = BigInt(unpaid.start.gasUsed);
  const finishGas = BigInt(unpaid.finish!.gasUsed);
  const fund = c.journal.fundBank;
  attack.note(`live: the wallet's unpaid hunt ${unpaid.huntId} used ${startGas} gas to start (tx ${unpaid.start.tx}) and ${finishGas} to finish (tx ${unpaid.finish!.tx}): ${startGas + finishGas} gas per hunt of cover used up`);
  if (fund) {
    const fundGas = BigInt(fund.gasUsed);
    const ratio = ((startGas + finishGas) * 1000n) / fundGas;
    attack.note(`live: one top-up through the Outfitter used ${fundGas} gas (tx ${fund.tx}) and added cover for 1,000 hunts. Undoing it costs an attacker ${(startGas + finishGas) * 1000n} gas: ${ratio} times what the top-up cost`);
    attack.check(ratio > 100n, "using cover up costs an attacker far more gas than putting it back costs anyone", `${ratio} to 1`);
    const price = await chain.publicClient.getGasPrice();
    attack.note(`at today's gas price of ${price} wei, emptying the ${capacity} hunts of cover there are now would cost about ${Number((startGas + finishGas) * capacity * price) / 1e18} Sepolia ETH, and one address can only do it one hunt at a time`);
  }
  attack.note("a player who never finishes holds one hunt of cover and blocks only themselves: one live hunt per address, and anyone may finish it after the dig window.");

  console.log("");
  await runFork(
    attack,
    c,
    "C5_Liveness",
    {
      test_C5_3_aFullBankRefusesAStartAndAnyonesTopUpReopensIt:
        "starting on a full bank (BankFull), then trying to keep it full: a gift of cUSDT changes nothing, and a stranger's free top-up reopens it even while the owner has the game paused; six top-ups in a row hit no ceiling",
      test_C5_3_whatUsingUpCoverCostsAgainstPuttingItBack: "HELD using cover up is at least 100 times dearer in gas than replacing it, measured on the fork with an attacker contract that needs no money and no relayer",
    },
    { isolate: true, test: "test_C5_3" },
  );
  attack.note("the named non-goal stands: filling cUSDT's whole 64-bit supply with free mock USDT would stop every wrap, for every app on cUSDT. Not tried: it is an attack on Zama's token, outside this audit.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
