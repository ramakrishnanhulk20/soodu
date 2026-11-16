// C1.4: the treasure handle is written once, at start, and never reassigned.
// C1.6: the treasure is uniform over all 256 squares and fixed before the first dig.
// How they could fail: a treasure that is drawn or redrawn after the player has started digging, or a draw
// that is bounded or reduced in a way that favours some squares. For every hunt the game has seen, the
// handle Zama's executor returned for the random draw inside the start transaction is compared with the
// treasure handle the game holds now and with the handle it made public at reveal. Sends nothing.
import { type Hex, type TransactionReceipt, isAddressEqual, parseAbiItem, toEventSelector } from "viem";
import { type Chain, openChain } from "./lib/chain.js";
import { handleType, handlesOf, huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";

const claim = process.argv.includes("--c1-6") ? "C1.6" : "C1.4";
const attack =
  claim === "C1.4"
    ? new Attack("C1.4", "c1-4-treasure-once", "the treasure is drawn once, at the start, and never replaced")
    : new Attack("C1.6", "c1-6-treasure-draw", "the treasure is one unbounded random byte, drawn before the first dig");

const FHE_RAND = toEventSelector("FheRand(address,uint8,bytes16,bytes32)").toLowerCase();
const FHE_RAND_BOUNDED = toEventSelector("FheRandBounded(address,uint256,uint8,bytes16,bytes32)").toLowerCase();

type Draw = { handle: Hex; type: number; seed: Hex };

/** The random draws the game asked Zama's executor for in one transaction. */
function drawsIn(chain: Chain, receipt: TransactionReceipt): { plain: Draw[]; bounded: number } {
  const plain: Draw[] = [];
  let bounded = 0;
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, chain.scope.hosts.executor)) continue;
    const topic = log.topics[0]?.toLowerCase();
    const caller = `0x${(log.topics[1] ?? "").slice(-40)}`;
    if (caller.toLowerCase() !== chain.scope.game.toLowerCase()) continue;
    if (topic === FHE_RAND_BOUNDED) bounded++;
    if (topic !== FHE_RAND) continue;
    plain.push({
      type: Number.parseInt(log.data.slice(2, 66), 16),
      seed: `0x${log.data.slice(66, 98)}` as Hex,
      handle: `0x${log.data.slice(130, 194)}`.toLowerCase() as Hex,
    });
  }
  return { plain, bounded };
}

async function main(): Promise<void> {
  const chain = await openChain();
  const { scope, gameAbi } = chain;
  const head = await chain.head();
  const logs = <T>(event: string) =>
    chain.publicClient.getLogs({ address: scope.game, event: parseAbiItem(event) as never, fromBlock: scope.gameBlock, toBlock: head }) as Promise<T[]>;
  type Log = { transactionHash: Hex; blockNumber: bigint; args: Record<string, unknown> };
  const [starts, digs, reveals] = await Promise.all([
    logs<Log>("event HuntStarted(uint256 indexed huntId, address indexed player)"),
    logs<Log>("event Dug(uint256 indexed huntId, uint8 digIndex, bytes32 clue)"),
    logs<Log>("event RevealRequested(uint256 indexed huntId, bytes32 treasure)"),
  ]);
  attack.note(`${starts.length} hunts started on this game so far, ${digs.length} digs, ${reveals.length} reveals requested`);

  const seeds = new Set<string>();
  const handlesSeen = new Set<string>();
  const revealed: number[] = [];
  let fixedBeforeFirstDig = 0;
  for (const start of starts) {
    const huntId = start.args.huntId as bigint;
    const receipt = await chain.publicClient.getTransactionReceipt({ hash: start.transactionHash });
    const { plain, bounded } = drawsIn(chain, receipt);
    const now = await handlesOf(chain, huntId);
    const state = await huntOf(chain, huntId);
    const draw = plain[0];
    const firstDig = digs.filter((d) => d.args.huntId === huntId).sort((a, b) => Number(a.blockNumber - b.blockNumber))[0];
    const reveal = reveals.find((r) => r.args.huntId === huntId);
    const where = `hunt ${huntId}, start tx ${start.transactionHash}`;
    if (claim === "C1.4") {
      const same = plain.length === 1 && draw !== undefined && draw.handle === now.treasure.toLowerCase();
      attack.check(same, `hunt ${huntId} (${state.stage}, ${state.digs} digs): the treasure handle the game holds now is the one drawn inside its start transaction`, where);
      if (reveal) {
        attack.check((reveal.args.treasure as Hex).toLowerCase() === draw?.handle, `hunt ${huntId}: the handle made public at reveal is that same handle`, `reveal tx ${reveal.transactionHash}`);
      }
    } else {
      attack.check(
        plain.length === 1 && bounded === 0 && draw?.type === 2 && handleType(now.treasure) === "euint8",
        `hunt ${huntId}: the start made exactly one random draw, unbounded, of type 8-bit (256 equally likely values, no reduction step)`,
        where,
      );
      if (firstDig) {
        const before = start.blockNumber < firstDig.blockNumber || start.transactionHash !== firstDig.transactionHash;
        if (before) fixedBeforeFirstDig++;
        attack.check(before, `hunt ${huntId}: the draw (block ${start.blockNumber}) is in an earlier transaction than the first dig (block ${firstDig.blockNumber})`);
      }
    }
    if (draw) {
      seeds.add(draw.seed);
      handlesSeen.add(draw.handle);
    }
    if (state.stage === "Revealed") revealed.push(state.clearTreasure);
  }
  if (claim === "C1.4") {
    attack.check(handlesSeen.size === starts.length, `all ${starts.length} hunts have different treasure handles`);
    attack.note("the contract writes h.treasure in one place only, the start callback (SoloHunt.sol:237); no other function assigns it.");
  } else {
    attack.check(seeds.size === starts.length, `all ${starts.length} draws used different public seeds`);
    attack.note(`${fixedBeforeFirstDig} hunts with digs had their treasure fixed before the first dig`);
    attack.note(`treasures revealed so far: ${revealed.map((t) => `0x${t.toString(16).padStart(2, "0")}`).join(", ") || "none"}`);
    attack.untested(
      "that the 256 squares really are equally likely",
      `${revealed.length} revealed treasures cannot show a distribution over 256 squares (a fair test needs thousands). The draw's fairness and unpredictability are Zama's generator, the threat model's assumption 1`,
    );
  }
  void gameAbi;
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
