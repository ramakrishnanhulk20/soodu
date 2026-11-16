// C5.1: every function's worst-case encrypted compute (total and longest dependent chain), including
// cUSDT's own work in start and finish, is measured and under half of each limit. The contract can never
// change, so a function over a limit would be bricked for good.
// How it could fail: an action that needs more than Zama's meter allows, today or after a small rise in
// cUSDT's share. Measured on a local fork of Sepolia against the real deployed game and Zama's real meter:
// the fork lowers the meter's caps (as the meter's owner, which only a fork can do) until the action stops
// fitting, which gives its exact use. Every dig runs the same operations whatever the squares, so one dig
// is the worst case.
import { parseAbi } from "viem";
import { openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C5.1", "c5-1-compute", "start, dig and finish each use under half of Zama's compute limits");
const meterAbi = parseAbi(["function getMaxHCUPerTx() view returns (uint48)", "function getMaxHCUDepthPerTx() view returns (uint48)"]);

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const [total, depth] = await Promise.all([
    chain.read<number>(chain.scope.hosts.hcuLimit, meterAbi, "getMaxHCUPerTx"),
    chain.read<number>(chain.scope.hosts.hcuLimit, meterAbi, "getMaxHCUDepthPerTx"),
  ]);
  attack.note(`Zama's live limits, read from the meter the game is wired to (${chain.scope.hosts.hcuLimit}): ${total} per transaction, ${depth} of depth`);
  await runFork(
    attack,
    c,
    "C5_Liveness",
    { test_C5_1_everyActionUsesUnderHalfOfBothComputeLimits: "HELD start, dig and finish each use under half of the live total and depth limits (the exact figures are in the forge output above)" },
    { isolate: true, test: "test_C5_1" },
  );
  attack.note("not measured: publish, requestReveal and confirmReveal. They run no encrypted operation, only access-list and signature calls, which the meter does not count.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
