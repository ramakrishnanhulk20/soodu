// C3.8: every function that calls out sets its final state first and cannot be re-entered.
// How it could fail: the game calls cUSDT (an upgradeable contract Zama controls) inside finish,
// claimPayout and fund. No call in the game ever hands control to a player: cUSDT's plain transfer has no
// receiver hook, and the game calls nothing else but the mock USDT and Zama's host contracts. So the only
// party that can try to re-enter is the token itself, after a hostile upgrade. That needs a hostile token,
// so it runs on a local fork: the test writes hostile code over cUSDT's address and has it call back into
// every function of the game during a payout, a claim and a deposit.
import { openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.8", "c3-8-reentry", "nothing in the game can be re-entered");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  await runFork(
    attack,
    c,
    "C3_8_Reentry",
    {
      test_C3_8_hostileTokenCannotReenterDuringFinish:
        "a hostile token calling back during the payout inside finish: finish of the same hunt and of another, claimPayout, fund, a new start through the callback, dig, requestReveal, confirmReveal, publish and rescueERC20",
      test_C3_8_hostileTokenCannotReenterDuringClaimPayout: "a hostile token calling back during claimPayout: finish, claimPayout again, fund and a new start",
      test_C3_8_hostileTokenCannotReenterDuringFund: "a hostile token calling back during fund's wrap, while the deposit counter is already raised: a new start, finish, claimPayout and fund",
    },
    { isolate: true },
  );
  attack.note("dig, requestReveal, confirmReveal and publish carry no guard. Inside a payout each is stopped by state finish wrote before it called out, which the test checks one by one.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
