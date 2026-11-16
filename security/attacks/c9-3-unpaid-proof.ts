// C9.3: the unpaid constant clue lies outside 0 to 5, and publish includes the paid flag and the winnings,
// so the page can prove an unpaid hunt or a payout instead of inferring it.
// How it could fail: an unpaid hunt whose clues could pass for real ones, or a published hunt whose paid
// flag or winnings stay sealed, which would leave "this hunt was not paid" or "this hunt was paid X" as
// claims nobody can check. Live: the security wallet's own hunt that sent 6 cUSDT (not the fee) and dug
// once is revealed and published, and everything is read back as a stranger would read it.
import { aclAbi } from "./lib/chain.js";
import { ensureConfirmed, ensureHunt, ensurePublished, openCampaign } from "./lib/campaign.js";
import { handlesOf, huntOf, squareName } from "./lib/hunt.js";
import { readPublished } from "./lib/published.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C9.3", "c9-3-unpaid-proof", "an unpaid hunt and a payout can be proven, not guessed");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  const unpaidClue = await chain.read<number>(scope.game, gameAbi, "UNPAID_CLUE");
  attack.check(unpaidClue === 7, "the live game's UNPAID_CLUE is 7, outside the real clue levels 0 to 5", `${unpaidClue}`);

  const entry = await ensureHunt(c, "U6", { digs: 1, finished: true });
  const huntId = BigInt(entry.huntId);
  const dig = entry.digs[0]!;
  attack.check(dig.clue === unpaidClue, `the wallet's hunt ${huntId} sent ${entry.fee}; the clue its player opened privately after digging ${squareName(dig.square)} was ${dig.clue}`, attack.tx("dig", dig.tx));

  const handles = await handlesOf(chain, huntId);
  const before = await huntOf(chain, huntId);
  if (!before.published) {
    const sealed = await Promise.all([handles.paid, handles.winnings, handles.clues[0]!].map((h) => chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [h])));
    attack.check(sealed.every((isPublic) => !isPublic), "before publish, the paid flag, the winnings and the clue are not public");
  }
  const { treasure } = await ensureConfirmed(c, entry);
  await ensurePublished(c, entry);
  const nowPublic = await Promise.all([handles.paid, handles.winnings, handles.clues[0]!, handles.squares[0]!].map((h) => chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [h])));
  attack.check(nowPublic.every(Boolean), "after publish, the paid flag, the winnings, the clue and the dug square are all public on Zama's access list", entry.publish ? attack.tx("publish", entry.publish.tx) : "");

  const hunt = await readPublished(c, huntId);
  if (hunt === undefined) throw new Error("the hunt is not revealed and published after all");
  attack.check(hunt.signed, "the published values carry key-holder signatures Zama's KMSVerifier accepts for exactly these handles and values", hunt.detail);
  attack.check(hunt.paid === false, "proven, not inferred: the published paid flag opens to false");
  attack.check(hunt.winnings === 0n, "proven, not inferred: the published winnings open to 0");
  attack.check(hunt.digs[0]!.clue === unpaidClue && hunt.digs[0]!.square === dig.square, `the published clue is ${hunt.digs[0]!.clue} and the published square is the one the wallet dug, ${squareName(hunt.digs[0]!.square)}`);
  const real = await chain.read<number>(scope.game, gameAbi, "clueOf", [treasure, dig.square]);
  attack.check(real >= 0 && real <= 5 && real !== unpaidClue, `a paid dig on that square would have had clue ${real} (treasure ${squareName(treasure)}); the unpaid 7 cannot be read as any real clue`);
  attack.note("what this does not cover: how the page shows it. The page is not built yet.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
