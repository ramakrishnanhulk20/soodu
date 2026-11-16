// Not an attack. Finishes any hunt the security wallet left live, so the wallet can start a fresh one next
// time, and prints what the whole run sent and what the wallet holds.
import { formatEther } from "viem";
import { ensureFinished, openCampaign } from "./lib/campaign.js";
import { huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("TIDY", "tidy", "leave no hunt of the security wallet live");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi, wallet } = chain;
  for (const entry of Object.values(c.journal.hunts)) {
    const state = await huntOf(chain, BigInt(entry.huntId));
    if (state.stage !== "Live") continue;
    await ensureFinished(c, entry);
    attack.held(`hunt ${entry.huntId} (${entry.kind}) was still live and is now finished`, attack.tx("finish", entry.finish!.tx));
  }
  const live = await chain.read<bigint>(scope.game, gameAbi, "liveHuntOf", [wallet.address]);
  attack.check(live === 0n, "the security wallet has no live hunt");
  for (const entry of Object.values(c.journal.hunts)) {
    const state = await huntOf(chain, BigInt(entry.huntId));
    attack.note(`hunt ${entry.huntId} (${entry.kind}, sent ${entry.fee}): ${state.stage}, ${state.digs} digs${state.published ? ", published" : ""}`);
  }
  const [balance, nonce, capacity] = await Promise.all([
    chain.publicClient.getBalance({ address: wallet.address }),
    chain.publicClient.getTransactionCount({ address: wallet.address }),
    chain.read<bigint>(scope.game, gameAbi, "capacityLeft"),
  ]);
  attack.note(`security wallet ${wallet.address}: ${formatEther(balance)} Sepolia ETH left, ${nonce} transactions sent in all`);
  attack.note(`the game can still take ${capacity} hunts`);
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
