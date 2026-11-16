// C6.2: so that a hunt's trace does not show whether it won, the site plays out every unused shovel before
// finishing, re-digging a square already dug, each padding dig its own ordinary dig transaction.
// How it could fail, on the contract's side: a re-dig of a square that looks different on chain from a
// first dig, or that changes the winnings. Read from the chain, as a stranger would: the published hunts
// that dug the same square more than once. The site itself is not built yet, so its half is not tested.
import { type Hex, parseAbiItem } from "viem";
import { openCampaign } from "./lib/campaign.js";
import { squareName } from "./lib/hunt.js";
import { allPublished } from "./lib/published.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C6.2", "c6-2-padding", "a padding dig is an ordinary dig and never changes the winnings");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  const head = await chain.head();
  type Log = { transactionHash: Hex; args: { huntId: bigint; digIndex: number } };
  const dugLogs = (await chain.publicClient.getLogs({
    address: scope.game,
    event: parseAbiItem("event Dug(uint256 indexed huntId, uint8 digIndex, bytes32 clue)"),
    fromBlock: scope.gameBlock,
    toBlock: head,
  })) as unknown as Log[];
  const table = await Promise.all([0n, 1n, 2n, 3n, 4n, 5n].map((index) => chain.read<bigint>(scope.game, gameAbi, "prizeForDig", [index])));

  const hunts = await allPublished(c);
  let padded = 0;
  for (const hunt of hunts) {
    const seen = new Map<number, number>();
    const repeats: number[] = [];
    hunt.digs.forEach((dig, index) => {
      if (seen.has(dig.square)) repeats.push(index);
      else seen.set(dig.square, index);
    });
    if (repeats.length === 0 || !hunt.signed) continue;
    padded++;
    const firstHit = hunt.digs.findIndex((d) => d.square === hunt.treasure);
    const expected = hunt.paid && firstHit >= 0 ? table[firstHit]! : 0n;
    attack.check(
      hunt.winnings === expected,
      `hunt ${hunt.huntId}: digs ${repeats.map((i) => i + 1).join(", ")} re-dug a square already dug (${squareName(hunt.digs[repeats[0]!]!.square)}), and the winnings are still the first hit's, ${Number(hunt.winnings) / 1e6} cUSDT`,
    );
    // A re-dig with a fresh encryption carries a new handle, so nobody watching can tell it repeats a square.
    const handles = new Set(hunt.digs.map((d) => d.squareHandle.toLowerCase()));
    attack.check(handles.size === hunt.digs.length, `hunt ${hunt.huntId}: every dig, repeats included, carried a different encrypted input, so the chain does not show that a square was repeated`, `${handles.size} distinct handles for ${hunt.digs.length} digs`);
    // Gas and events of the repeats against the first-time digs of the same hunt.
    const receipts = await Promise.all(
      dugLogs.filter((log) => log.args.huntId === hunt.huntId).map(async (log) => ({ index: Number(log.args.digIndex), receipt: await chain.publicClient.getTransactionReceipt({ hash: log.transactionHash }), tx: await chain.publicClient.getTransaction({ hash: log.transactionHash }) })),
    );
    const direct = receipts.filter((r) => r.tx.to?.toLowerCase() === scope.game.toLowerCase());
    if (direct.length === hunt.digs.length) {
      const shape = (r: (typeof direct)[number]): string => r.receipt.logs.map((log) => `${log.address}:${log.topics[0]}:${log.topics.length}:${log.data.length}`).join("|");
      const shapes = new Set(direct.map(shape));
      const spread = direct.map((r) => {
        const bytes = Buffer.from(r.tx.input.slice(2), "hex");
        const zeros = bytes.filter((b) => b === 0).length;
        return r.receipt.gasUsed - 21_000n - 4n * BigInt(zeros) - 16n * BigInt(bytes.length - zeros);
      });
      const low = spread.reduce((a, b) => (a < b ? a : b));
      const high = spread.reduce((a, b) => (a > b ? a : b));
      attack.check(shapes.size === 1, `hunt ${hunt.huntId}: the repeat digs emitted the same events as the first-time digs`);
      attack.check(high - low <= 4n, `hunt ${hunt.huntId}: the repeat digs used the same execution gas as the first-time digs`, `between ${low} and ${high}; the 4 gas step follows the block, see C6.1`);
    }
  }
  attack.note(`${hunts.length} published hunts read; ${padded} of them repeated a square`);
  if (padded === 0) attack.untested("a re-dig of an already dug square", "no published hunt on this game has repeated a square yet");
  attack.note("seen while testing C1.3: the game accepts a player's own earlier input a second time. A padding dig that reused an input, instead of encrypting the square again, would show on chain as the same handle twice. The site must encrypt afresh for every padding dig.");
  attack.untested(
    "the site's half of C6.2",
    "that every hunt played on the site is padded to six digs, one send per dig at the pace of played digs, with finish alone. The site is not built yet, and this audit covers the contracts",
  );
  attack.note("someone scripting the contract directly can still stop early and show their own result: the threat model says so.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
