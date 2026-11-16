// C5.2: no unbounded loop. publish covers at most six digs.
// How it could fail: a loop whose length a caller controls could be made too long to fit in a block, and
// on a contract that cannot change that function would be stuck for good. The only loop that writes is in
// publish, over the hunt's digs. Read from the chain: the gas of every publish there has been, by number of
// digs, and the refusal of a seventh dig. Sends only what it needs to have the wallet's own hunts published.
import { type Hex, parseAbiItem, toHex } from "viem";
import { ensureConfirmed, ensureHunt, ensurePublished, openCampaign } from "./lib/campaign.js";
import { huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C5.2", "c5-2-bounded-loop", "publish does a bounded amount of work: at most six digs");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi, wallet } = chain;
  const shovels = await chain.read<number>(scope.game, gameAbi, "SHOVELS");
  attack.check(shovels === 6, "the live game's SHOVELS is 6", `${shovels}`);
  for (const [kind, digs] of [["U0", 0], ["U6", 1], ["P5", 6]] as const) {
    const entry = await ensureHunt(c, kind, { digs, finished: true });
    await ensureConfirmed(c, entry);
    await ensurePublished(c, entry);
  }
  const head = await chain.head();
  type Log = { transactionHash: Hex; args: { huntId: bigint } };
  const published = (await chain.publicClient.getLogs({
    address: scope.game,
    event: parseAbiItem("event HuntPublished(uint256 indexed huntId)"),
    fromBlock: scope.gameBlock,
    toBlock: head,
  })) as unknown as Log[];
  const byDigs = new Map<number, bigint[]>();
  for (const log of published) {
    const [receipt, tx, state] = await Promise.all([
      chain.publicClient.getTransactionReceipt({ hash: log.transactionHash }),
      chain.publicClient.getTransaction({ hash: log.transactionHash }),
      huntOf(chain, log.args.huntId),
    ]);
    if (tx.to?.toLowerCase() !== scope.game.toLowerCase()) continue;
    byDigs.set(state.digs, [...(byDigs.get(state.digs) ?? []), receipt.gasUsed]);
    attack.note(`publish of hunt ${log.args.huntId} (${state.digs} digs): ${receipt.gasUsed} gas, tx ${log.transactionHash}`);
  }
  const counts = [...byDigs.keys()].sort((a, b) => a - b);
  for (const digs of counts) {
    const gas = new Set(byDigs.get(digs)!.map(String));
    attack.check(gas.size === 1, `every publish of a hunt with ${digs} digs used the same gas, ${[...gas].join(" / ")}`);
  }
  const most = counts[counts.length - 1];
  if (most === shovels && byDigs.has(0)) {
    const full = byDigs.get(shovels)![0]!;
    const empty = byDigs.get(0)![0]!;
    attack.check(full < 5_000_000n, `the largest publish there can be, a hunt with all ${shovels} digs, used ${full} gas: ${(Number(full) / 16_777_216 * 100).toFixed(1)}% of a 2^24 transaction`, `${empty} gas with no digs, about ${(full - empty) / BigInt(shovels)} more per dig`);
  } else {
    attack.untested("the gas of the largest publish", "no hunt with all six digs and none with zero digs have both been published by a direct transaction yet");
  }
  // The loop cannot be made longer: a seventh dig is refused, so no hunt ever holds more than six.
  const own = c.journal.hunts.P5;
  if (own) {
    const state = await huntOf(chain, BigInt(own.huntId));
    attack.check(state.digs === shovels, `the wallet's paid hunt ${own.huntId} holds ${state.digs} digs, the most any hunt has`);
  }
  const all = await chain.read<bigint>(scope.game, gameAbi, "huntCount");
  let over = 0;
  for (let id = 1n; id <= all; id++) if ((await huntOf(chain, id)).digs > shovels) over++;
  attack.check(over === 0, `none of the ${all} hunts on the game holds more than ${shovels} digs`);
  attack.note("a seventh dig is refused with NoShovelsLeft: c4-2-transitions.ts tried it on a live hunt with six digs. The contract's only other loop is in the handlesOf view, fixed at six.");
  void toHex;
  void wallet;
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
