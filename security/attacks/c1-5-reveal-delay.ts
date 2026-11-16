// C1.5: the treasure becomes publicly decryptable only after the finish is final: the reveal delay is at
// least 96 blocks, and the constructor refuses less.
// How it could fail: a reveal one block early would publish the treasure of a hunt whose finish could still
// be reorganised away, leaving a live hunt whose answer is public. Live, on the security wallet's own
// finished paid hunt: requestReveal is sent for real a block or two before finish + 96 (it must be mined as
// a revert), asked by eth_call pinned to finish + 95 and to finish + 96, and then sent on time. Before the
// request the treasure is tried through the SDK's public decryption. The constructor's refusal of 95 needs
// a deployment, so it runs on a local fork.
import { type Hex } from "viem";
import { aclAbi } from "./lib/chain.js";
import { earlyReveal, ensureHunt, ensureRevealRequested, openCampaign, waitForBlock } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { handlesOf, huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";
import { isAclPublicRefusal, makeSdk, refusalText, tryOpenPublicly } from "./lib/zama.js";

const attack = new Attack("C1.5", "c1-5-reveal-delay", "the treasure cannot be made public before finish + 96 blocks");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  const entry = await ensureHunt(c, "P5", { digs: 6, finished: true });
  const huntId = BigInt(entry.huntId);
  const [delay, minimum] = await Promise.all([chain.read<bigint>(scope.game, gameAbi, "revealDelay"), chain.read<bigint>(scope.game, gameAbi, "MIN_REVEAL_DELAY")]);
  attack.check(delay >= 96n && minimum === 96n, "the live game's reveal delay is 96 blocks and its built-in minimum is 96", `revealDelay ${delay}, MIN_REVEAL_DELAY ${minimum}`);
  let state = await huntOf(chain, huntId);
  const due = state.finishBlock + delay;
  const handles = await handlesOf(chain, huntId);
  const treasure = handles.treasure;
  const stranger = chain.throwaway();
  const request = { address: scope.game, abi: gameAbi, functionName: "requestReveal", args: [huntId] };
  attack.note(`target: the wallet's own hunt ${huntId}, finished at block ${state.finishBlock}; the reveal is allowed from block ${due}`);

  if (state.stage === "Finished") {
    let head = await chain.head();
    if (head < due - 10n) {
      attack.note(`head ${head}: waiting for block ${due - 10n} (about ${Math.ceil(Number(due - 10n - head) / 5)} minutes)`);
      await waitForBlock(chain, due - 10n);
      head = await chain.head();
    }
    // Before the request: the treasure is not public, and a public decryption is refused.
    const publicBefore = await chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [treasure]);
    attack.check(!publicBefore, `at block ${head}, before the request, Zama's access list does not mark the treasure as public`, treasure);
    const strangerSdk = makeSdk(chain.publicClient, stranger.walletClient);
    try {
      const attempt = await tryOpenPublicly(strangerSdk, treasure);
      if (attempt.opened) attack.succeeded(`the treasure was publicly decrypted before the reveal was requested: ${attempt.value}`, treasure);
      else if (isAclPublicRefusal(attempt.error)) attack.refused("anyone public-decrypting the finished hunt's treasure before the reveal is requested", refusalText(attempt.error).slice(0, 130));
      else attack.succeeded(`the public open failed, but not because of the access list: ${refusalText(attempt.error)}`, treasure);
    } finally {
      strangerSdk.terminate();
    }
    // The early transaction goes out three blocks before the due block, so it is mined one or two early.
    await waitForBlock(chain, due - 3n);
    head = await chain.head();
    if (head < due - 1n) {
      const early = await earlyReveal(c, entry);
      if (early.status === "reverted") {
        attack.refused(`requestReveal sent for real when the head was block ${head}`, `mined in block ${early.block} (finish + ${BigInt(early.block) - state.finishBlock}) as a revert: ${early.reason}`, attack.tx("tx", early.tx));
      } else {
        const mined = BigInt(early.block);
        if (mined < due) attack.succeeded(`requestReveal went through in block ${mined}, before finish + ${delay} = ${due}`, attack.tx("tx", early.tx));
        else attack.note(`the early attempt was mined late, in block ${mined}, at or past the due block, so it went through as it should; the pinned eth_calls below cover the early block`);
      }
    } else {
      attack.note(`the head (${head}) is already at the last early block, so no early transaction was sent; the pinned eth_calls below cover it`);
    }
  } else {
    for (const early of entry.earlyReveal) attack.refused("requestReveal sent for real before the due block (earlier run)", `mined in block ${early.block} as a revert: ${early.reason}`, attack.tx("tx", early.tx));
    attack.note(`the reveal of hunt ${huntId} was already requested (stage ${state.stage})`);
  }

  // The exact boundary by eth_call pinned to each block. A call pinned to block N runs as if in block N.
  await waitForBlock(chain, due);
  state = await huntOf(chain, huntId);
  for (const offset of [3n, 2n, 1n]) {
    const pinned = await chain.call(stranger.account.address, request, due - offset).catch(() => undefined);
    if (pinned === undefined) attack.note(`the RPC no longer has block ${due - offset}`);
    else attack.expectRevert(`requestReveal as of block ${due - offset} (finish + ${delay - offset})`, pinned, ["RevealTooEarly"], "eth_call pinned to that block");
  }
  const requestedAt = entry.reveal ? BigInt(entry.reveal.block) : undefined;
  if (requestedAt === undefined || requestedAt > due) {
    const onTime = await chain.call(stranger.account.address, request, due).catch(() => undefined);
    if (onTime !== undefined) attack.check(!onTime.reverted, `requestReveal as of block ${due} (finish + ${delay}) would go through, for anyone`, onTime.reverted ? onTime.detail : "eth_call pinned to that block");
  }

  await ensureRevealRequested(c, entry);
  const reveal = entry.reveal!;
  const mined = BigInt(reveal.block);
  attack.check(mined >= due, `the reveal that did go through was mined in block ${mined}, ${mined - state.finishBlock} blocks after the finish`, attack.tx("requestReveal", reveal.tx));
  const receipt = await chain.publicClient.getTransactionReceipt({ hash: reveal.tx });
  const requested = chain.events(receipt, scope.game, gameAbi, "RevealRequested");
  attack.check(requested.length === 1 && (requested[0]!.treasure as Hex).toLowerCase() === treasure.toLowerCase(), "it emitted RevealRequested with the stored treasure handle");
  const [treasurePublic, paidPublic, winningsPublic, cluePublic] = await Promise.all(
    [treasure, handles.paid, handles.winnings, handles.clues[0]!].map((h) => chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [h])),
  );
  attack.check(treasurePublic === true, "after the request the treasure is public on Zama's access list");
  const after = await huntOf(chain, huntId);
  if (!after.published) attack.check(!paidPublic && !winningsPublic && !cluePublic, "the request made nothing else public: the paid flag, the winnings and the clues stay sealed until the player publishes");

  console.log("");
  await runFork(
    attack,
    c,
    "C4_Transitions",
    { test_C1_5_theConstructorRefusesADelayOf95: "building the game with a reveal delay of 95 blocks" },
    { test: "test_C1_5_theConstructorRefusesADelayOf95" },
  );
  attack.note("the fork test test_C1_5_theTreasureGoesPublicOnlyFromFinishPlus96 (run by c4-2-transitions.ts, saved in its log) tries requestReveal on every one of the 96 blocks after a finish.");
  attack.note("what this does not cover: whether 96 blocks is enough for finality. That is arithmetic about Ethereum's epochs in the threat model, not something a script on one chain can attack.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
