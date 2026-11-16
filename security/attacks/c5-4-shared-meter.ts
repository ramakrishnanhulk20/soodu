// C5.4: the site's heaviest single send stays well under the per-transaction compute limit, and because
// the meter is shared by everything in a transaction, a dig or a finish that comes after another app's
// heavy call in the same bundle reverts rather than misbehaving.
// How it could fail: a dig that runs out of meter half way and leaves a shovel used with no clue, or a
// finish that closes with no payout. That needs heavy work and a dig inside one transaction, so it runs on
// a local fork of Sepolia against the real deployed game and Zama's real meter: a player contract burns
// compute first, then digs its own hunt, at 37 burn sizes. The finish case is in C3.3.
import { openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C5.4", "c5-4-shared-meter", "a dig squeezed out by other work in the same transaction reverts whole");

async function main(): Promise<void> {
  const c = await openCampaign();
  await runFork(
    attack,
    c,
    "C5_Liveness",
    {
      test_C5_4_aDigAfterSomeonesHeavyWorkRevertsWhole:
        "a dig sent after heavy encrypted work in the same transaction, at 37 burn sizes: it either goes through and counts, or the whole transaction reverts with no shovel used and nothing stored",
    },
    { isolate: true, test: "test_C5_4" },
  );
  attack.note("a dig's own use of the meter is measured in c5-1-compute.ts; the finish after a burn is refused with PayoutOutOfCompute in c3-3-payout.ts.");
  attack.untested("the site sending a refused dig again on its own", "the site is not built yet");
  c.close();
  attack.finish(c.chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
