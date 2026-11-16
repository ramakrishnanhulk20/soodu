// C1.2: apart from each dig's clue, no value derived from the treasure is ever lent, even for one
// transaction, to the player, to a contract the player controls, or to any address except cUSDT.
// How it could fail: a grant that lasts only for the transaction is as good as a permanent one, because a
// contract can use it or pass it on before the transaction ends. Proving that needs an attacker contract,
// so this runs in a local fork of Sepolia against the real deployed game (security/contracts/C1_2_NoLend.t.sol).
// The attacker's dig uses a real input proof from Zama's relayer, which the earlier fork tests could not do.
// Every refusal must be the access list's own, naming the attacker and, where it can, the handle. Two more
// fork tests show the one way the paid flag reaches the player, which C1.2 allows, and a stranger refused it.
import { openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C1.2", "c1-2-no-lend", "nothing derived from the treasure is lent to the player, even inside one transaction");

async function main(): Promise<void> {
  const c = await openCampaign();
  await runFork(attack, c, "C1_2_NoLend", {
    test_C1_2_playerContractStartsDigsFinishesAndTriesEveryHandle:
      "a player contract that starts, digs and finishes in one transaction, then tries to keep, borrow, publish, compute on and spend every handle the transaction touched, and to make cUSDT do it with what the game lent cUSDT",
    test_C1_2_playerRebuildsItsOwnPaidFlagInTheStartTransaction: "HELD as designed: the paid flag belongs to the player (C1.2)",
    test_C1_2_strangerCannotRebuildThePaidFlag:
      "a stranger contract that asks for the player's rebuild of the paid flag, eq(the amount cUSDT moved at start, 5 cUSDT), on the same amount handle",
  });
  attack.note(
    "each refusal counted above is the access list's own and names the attacker, and the handle tried where the error carries one: SenderNotAllowed(attacker) from the ACL for allow, lend and publish, ACLNotAllowed(handle, attacker) from the executor for compute, and 0x67cfe805(handle, attacker) for a spend. That last one is cUSDT's own guard, ERC7984UnauthorizedUseOfEncryptedAmount, which reads the same ACL (OZ ERC7984.sol:122). It is matched by selector against OZ 0.5.3 because the live cUSDT sits behind a proxy.",
  );
  attack.note("what a fork cannot show: the clear value of anything. It shows who may use which handle on Zama's real access list and executor.");
  c.close();
  attack.finish(c.chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
