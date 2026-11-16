// C2.3: every possible encrypted byte is a valid square (column in the low 4 bits, row in the high 4), so
// dig needs no range check. Column 3, row 10 encodes to 0xA3 on both sides.
// How it could fail: a byte the contract reads as off the island, or a page and a contract that disagree on
// which bits are the column. The deployed clueOf is asked live about the example square and its
// neighbours, and on a local fork about the corners; the exhaustive fork test in C2.1 shows no pair of
// bytes reverts or leaves 0 to 5. Sends nothing.
import { openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C2.3", "c2-3-every-byte-valid", "every byte is a square, column in the low 4 bits");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  const clue = (treasure: number, square: number) => chain.read<number>(scope.game, gameAbi, "clueOf", [treasure, square]);
  const column3row10 = 10 * 16 + 3;
  attack.check(column3row10 === 0xa3, "column 3, row 10 is the byte 0xA3 when the row goes in the high 4 bits");
  // If the contract read the column from the high bits instead, these neighbours would come out swapped.
  const expected: [string, number, number][] = [
    ["the same square", 0xa3, 5],
    ["one column right (0xA4)", 0xa4, 4],
    ["one column left (0xA2)", 0xa2, 4],
    ["one row down (0xB3)", 0xb3, 4],
    ["one row up (0x93)", 0x93, 4],
    ["two columns right (0xA5)", 0xa5, 3],
    ["four rows down (0xE3)", 0xe3, 2],
    ["ten rows up (0x03)", 0x03, 1],
    ["twelve columns right (0xAF)", 0xaf, 0],
    ["the far corner (0x0F)", 0x0f, 0],
  ];
  for (const [what, square, wanted] of expected) {
    const got = await clue(0xa3, square);
    attack.check(got === wanted, `live clueOf(0xA3, ${what}) is ${wanted}`, `got ${got}`);
  }
  // Bytes at the edges of the range are squares like any other.
  for (const [treasure, square] of [[0x00, 0x00], [0xff, 0xff], [0x00, 0xff], [0xff, 0x00], [0xf0, 0x0f]] as const) {
    const got = await clue(treasure, square);
    attack.check(got >= 0 && got <= 5, `live clueOf(0x${treasure.toString(16).padStart(2, "0")}, 0x${square.toString(16).padStart(2, "0")}) answers a clue (${got}) and does not revert`);
  }
  const dug = Object.values(c.journal.hunts).flatMap((h) => h.digs.map((d) => `0x${d.square.toString(16).padStart(2, "0")}`));
  attack.note(`squares the security wallet really dug on the live game, each accepted with no range check: ${dug.join(", ")}`);

  console.log("");
  await runFork(
    attack,
    c,
    "C2_Clue",
    { test_C2_3_theEncodingExampleAndTheCorners: "HELD the example square, its four neighbours and the four corners give the clues the encoding predicts on the deployed contract" },
    { test: "test_C2_3" },
  );
  attack.note("what this does not cover: the browser's encoder. The page is not built yet; the threat model says it will call clueOf instead of keeping its own copy.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
