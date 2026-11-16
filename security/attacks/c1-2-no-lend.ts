// C1.2: apart from each dig's clue, no value derived from the treasure is ever lent, even for one
// transaction, to the player, to a contract the player controls, or to any address except cUSDT.
// How it could fail: a grant that lasts only for the transaction is as good as a permanent one, because a
// contract can use it or pass it on before the transaction ends. Proving that needs an attacker contract,
// so this runs in a local fork of Sepolia against the real deployed game (security/contracts/C1_2_NoLend.t.sol).
// The attacker's dig uses a real input proof from Zama's relayer, which the earlier fork tests could not do.
import { openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C1.2", "c1-2-no-lend", "nothing derived from the treasure is lent to the player, even inside one transaction");

async function main(): Promise<void> {
  const c = await openCampaign();
  await runFork(attack, c, "C1_2_NoLend", {
    test_C1_2_playerContractStartsDigsFinishesAndTriesEveryHandle:
      "a player contract that starts, digs and finishes in one transaction, then tries to keep, borrow, publish, compute on and spend every handle the transaction touched, and to make cUSDT do it with what the game lent cUSDT",
  });
  attack.note("what a fork cannot show: the clear value of anything. It shows who may use which handle on Zama's real access list and executor.");
  c.close();
  attack.finish(c.chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
