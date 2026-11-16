// C2.1: for all 65,536 pairs of treasure and dig, the encrypted clue equals one written reference:
// distance 0 is a hit (level 5), 1 is level 4, 2 to 3 level 3, 4 to 6 level 2, 7 to 10 level 1, 11 or more
// level 0.
// C2.2: no distance that is used can wrap.
// How they could fail: a clue that lies. A wrapped distance or a threshold off by one would send an honest
// player the wrong way, and "Check my hunt" would call a fair hunt unfair. Two parts:
//  1. the deployed contract's own plain rule, clueOf, against a reference written from the threat model's
//     words, for all 65,536 pairs. It runs on a local fork so 65,536 calls do not load a public RPC.
//  2. the encrypted path, live: every hunt on the game that has been revealed and published (the security
//     wallet's and everyone else's) has each published clue compared with clueOf for its proven treasure
//     and published square. This part is a sample, not all pairs.
import { ensureConfirmed, ensureHunt, ensurePublished, openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { referenceClue, squareName } from "./lib/hunt.js";
import { allPublished } from "./lib/published.js";
import { Attack } from "./lib/report.js";

const wrapOnly = process.argv.includes("--c2-2");
const attack = wrapOnly
  ? new Attack("C2.2", "c2-2-no-wrap", "no distance that is used can wrap")
  : new Attack("C2.1", "c2-1-clue-rule", "every clue follows the one written rule");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  await runFork(
    attack,
    c,
    "C2_Clue",
    {
      test_C2_everyPairOfTreasureAndDigFollowsTheWrittenRule: wrapOnly
        ? "HELD the deployed plain rule is right for every pair, including every pair where one axis runs the other way and a plain subtraction would wrap (the count is in the forge output above)"
        : "HELD the deployed plain rule equals the written reference for all 65,536 pairs, never reverts and never leaves 0 to 5",
    },
    { test: "test_C2_everyPair" },
  );

  // The wallet's own paid hunt, revealed and published, joins the published hunts already on the game.
  const own = await ensureHunt(c, "P5", { digs: 6, finished: true });
  await ensureConfirmed(c, own);
  await ensurePublished(c, own);
  const hunts = await allPublished(c);
  let compared = 0;
  // Which way each axis ran, dig against treasure: below, same or above. A wrap could only show on "below".
  const directions = { column: { below: 0, same: 0, above: 0 }, row: { below: 0, same: 0, above: 0 } };
  for (const hunt of hunts) {
    if (!hunt.signed) {
      attack.succeeded(`the published values of hunt ${hunt.huntId} fail the key holders' signature check`, hunt.detail);
      continue;
    }
    if (!hunt.paid) continue;
    const lines: string[] = [];
    let wrong = 0;
    for (const [index, dig] of hunt.digs.entries()) {
      const onChain = await chain.read<number>(scope.game, gameAbi, "clueOf", [hunt.treasure, dig.square]);
      if (dig.clue !== onChain || onChain !== referenceClue(hunt.treasure, dig.square)) wrong++;
      lines.push(`dig ${index + 1} ${squareName(dig.square)} clue ${dig.clue}${dig.clue === onChain ? "" : ` BUT clueOf says ${onChain}`}`);
      const side = (a: number, b: number): "below" | "same" | "above" => (a < b ? "below" : a > b ? "above" : "same");
      directions.column[side(dig.square & 0x0f, hunt.treasure & 0x0f)]++;
      directions.row[side(dig.square >> 4, hunt.treasure >> 4)]++;
      compared++;
    }
    const mine = hunt.huntId.toString() === own.huntId ? " (the wallet's own)" : "";
    attack.check(wrong === 0, `hunt ${hunt.huntId}${mine}, treasure ${squareName(hunt.treasure)}: all ${hunt.digs.length} published clues equal the contract's clueOf and the written rule`, lines.join("; "));
  }
  // The clues the wallet opened privately while playing must be the ones it later published.
  const mineNow = hunts.find((h) => h.huntId.toString() === own.huntId);
  if (mineNow) {
    const same = own.digs.every((d, index) => mineNow.digs[index]?.clue === d.clue && mineNow.digs[index]?.square === d.square);
    attack.check(same, "the clues the wallet opened privately during its hunt are the ones made public afterwards, on the squares it chose");
  }
  attack.note(`encrypted clues compared with the rule: ${compared}, across ${hunts.filter((h) => h.paid).length} paid published hunts. That is a sample of the 65,536 pairs, not all of them.`);
  attack.note(`which way the dig lay from the treasure. Columns: ${directions.column.below} below, ${directions.column.same} same, ${directions.column.above} above. Rows: ${directions.row.below} below, ${directions.row.same} same, ${directions.row.above} above.`);
  if (wrapOnly) {
    const bothWays = directions.column.below > 0 && directions.column.above > 0 && directions.row.below > 0 && directions.row.above > 0;
    if (bothWays) attack.held("the live encrypted samples include digs on both sides of the treasure on both axes, and each got the right clue, so neither subtraction order produced a wrapped distance");
    else attack.untested("both subtraction orders on both axes in the live sample", "the published digs so far do not cover every direction");
  }
  attack.note("the encrypted rule computes both differences on each axis and keeps the one that does not wrap (lib/Clue.sol:55-57); the mock-chain sweep in packages/contracts covers more encrypted pairs than a live run can.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
