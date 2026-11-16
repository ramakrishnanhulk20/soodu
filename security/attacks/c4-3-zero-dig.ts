// C4.3: every encrypted field of a hunt is initialised at start and kept on the contract's access list,
// so finish, reveal and publish work on a hunt with zero digs.
// How it could fail: a field left empty until the first dig would make finish, reveal or publish revert on
// a hunt nobody dug, and a hunt that cannot finish leaves its player stuck on HuntAlreadyLive. Live: the
// security wallet's own hunt that sent no fee and made no dig is finished, revealed, confirmed and
// published for real.
import { type Hex } from "viem";
import { aclAbi } from "./lib/chain.js";
import { ensureConfirmed, ensureHunt, ensurePublished, openCampaign } from "./lib/campaign.js";
import { foundHandle, handlesOf, huntOf, squareName } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";
import { keyHoldersSigned, openPublicly } from "./lib/zama.js";

const attack = new Attack("C4.3", "c4-3-zero-dig", "a hunt with no digs still finishes, reveals and publishes");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi, wallet } = chain;
  const entry = await ensureHunt(c, "U0", { finished: true });
  const huntId = BigInt(entry.huntId);
  const handles = await handlesOf(chain, huntId);
  const { found, layoutMatches } = await foundHandle(chain, huntId, handles);
  attack.check(layoutMatches, "the hunt's stored handles were read from its record");
  const fields: [string, Hex][] = [["treasure", handles.treasure], ["paid flag", handles.paid], ["found flag", found], ["winnings", handles.winnings]];
  for (const [name, handle] of fields) {
    const initialised = BigInt(handle) !== 0n;
    const kept = initialised && (await chain.read<boolean>(scope.hosts.acl, aclAbi, "persistAllowed", [handle, scope.game]));
    attack.check(kept, `the ${name} of a hunt with no digs is set and the game is allowed on it`, handle);
  }
  attack.check(handles.squares.every((h) => BigInt(h) === 0n) && handles.clues.every((h) => BigInt(h) === 0n), "it has no dug squares and no clues");
  attack.check(entry.finish !== undefined && !entry.finish.deferred, `finish worked with zero digs and paid at once (deferred false)`, attack.tx("finish", entry.finish!.tx));
  attack.check((await chain.read<bigint>(scope.game, gameAbi, "liveHuntOf", [wallet.address])) !== huntId, "the player is not left stuck on it as a live hunt");

  const { treasure } = await ensureConfirmed(c, entry);
  attack.check(entry.reveal !== undefined, "requestReveal worked with zero digs", entry.reveal ? attack.tx("requestReveal", entry.reveal.tx) : "requested by someone else");
  let state = await huntOf(chain, huntId);
  attack.check(state.stage === "Revealed" && state.clearTreasure === treasure, `confirmReveal worked with zero digs: treasure ${squareName(treasure)}`, entry.confirm ? attack.tx("confirmReveal", entry.confirm.tx) : "");

  await ensurePublished(c, entry);
  state = await huntOf(chain, huntId);
  attack.check(state.published, "publish worked with zero digs", entry.publish ? `${attack.tx("publish", entry.publish.tx)}, gas used ${entry.publish.gasUsed}` : "");
  const opened = await openPublicly(c.sdk, "the published values of the zero-dig hunt", [handles.paid, handles.winnings]);
  const signed = await keyHoldersSigned(chain, [handles.paid, handles.winnings], opened.values, opened.proof);
  attack.check(signed.ok && opened.values[0] === 0n && opened.values[1] === 0n, "its published paid flag opens to false and its winnings to 0, with key-holder signatures Zama's KMSVerifier accepts", signed.detail);
  attack.note("its found flag and winnings were never replaced by a dig, so they are still the plain encryptions of false and 0 made at start: public constants that any contract can make (threat model C9.4).");

  // Those two constants across hunts started in different blocks.
  const siblings = [c.journal.hunts.U4, c.journal.hunts.UW].filter((h) => h !== undefined && h.digs.length === 0);
  for (const sibling of siblings) {
    const other = await handlesOf(chain, BigInt(sibling.huntId));
    const otherFound = await foundHandle(chain, BigInt(sibling.huntId), other);
    const same = other.winnings.toLowerCase() === handles.winnings.toLowerCase() && otherFound.found === found;
    attack.note(
      `hunt ${sibling.huntId}, started in block ${sibling.start.block} (this one in block ${entry.start.block}), ${same ? "holds the very same two handles" : "holds different handles"} for its untouched found flag and winnings`,
    );
    if (same) {
      const publicElsewhere = await chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [other.winnings]);
      attack.note(
        `so these handles do not depend on the block. Publishing this hunt made the shared "0" handle public for every hunt that has not dug yet (access list says public: ${publicElsewhere}). It is still only the number 0; the page's "Try to peek" must expect it to open.`,
      );
    }
  }
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
