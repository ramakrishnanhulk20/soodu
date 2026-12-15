// C4.2: one table defines every allowed transition; everything else reverts.
//   live -> finished (the player, any time; anyone from the dig deadline)
//   finished -> reveal requested (anyone, from finish plus the reveal delay)
//   reveal requested -> revealed (anyone, with a valid proof)
//   dig: only the player, only while live, before the deadline, fewer than six digs
//   publish: only the player, once the reveal has been requested
// How it could fail: a call that works in a stage where the table says it must not. Live eth_calls at
// hunts of the security wallet in each stage (live, finished, reveal requested) and at a revealed hunt of
// another team wallet. The exact boundary blocks are tested on a local fork (C4_Transitions.t.sol).
import { type Address, type Hex, decodeFunctionData, toHex } from "viem";
import { ensureHunt, ensureRevealRequested, liveHuntWithDigs, openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C4.2", "c4-2-transitions", "only the transitions in the table are possible");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi, wallet } = chain;
  const stranger = chain.throwaway().account.address;
  const anyHandle = toHex(1, { size: 32 });
  const game = (functionName: string, args: readonly unknown[]) => ({ address: scope.game, abi: gameAbi, functionName, args });
  const tryAs = (from: Address, functionName: string, args: readonly unknown[]) => chain.call(from, game(functionName, args));

  // Live.
  const paid = c.journal.hunts.P5;
  const live = paid && !paid.finish ? paid : await liveHuntWithDigs(c);
  const liveId = BigInt(live.huntId);
  const liveState = await huntOf(chain, liveId);
  const head = await chain.head();
  const digWindow = await chain.read<bigint>(scope.game, gameAbi, "digWindow");
  attack.note(`live: hunt ${liveId} (${live.kind}), ${liveState.digs} digs, started at block ${liveState.startBlock}, head ${head}, dig deadline ${liveState.startBlock + digWindow}`);
  attack.check(liveState.stage === "Live", `hunt ${liveId} is live`);
  const beforeDeadline = head + 2n < liveState.startBlock + digWindow;
  attack.expectRevert("live: a stranger digs it", await tryAs(stranger, "dig", [liveId, anyHandle, "0x01"]), ["NotPlayer"]);
  attack.expectRevert("live: the owner digs it", await tryAs(scope.deployer, "dig", [liveId, anyHandle, "0x01"]), ["NotPlayer"]);
  if (liveState.digs === 6) attack.expectRevert("live: the player digs a seventh time", await tryAs(wallet.address, "dig", [liveId, anyHandle, "0x01"]), ["NoShovelsLeft"]);
  if (beforeDeadline) {
    attack.expectRevert("live: a stranger finishes it before the dig deadline", await tryAs(stranger, "finish", [liveId]), ["NotYetFinishable"]);
    attack.expectRevert("live: the owner finishes it before the dig deadline", await tryAs(scope.deployer, "finish", [liveId]), ["NotYetFinishable"]);
  } else {
    attack.untested("a stranger's finish before the dig deadline", "this hunt's deadline has passed; the fork test covers the exact block");
  }
  attack.expectRevert("live: anyone requests the reveal", await tryAs(stranger, "requestReveal", [liveId]), ["NotFinished"]);
  attack.expectRevert("live: anyone confirms a reveal", await tryAs(stranger, "confirmReveal", [liveId, 0, "0x"]), ["NotRevealRequested"]);
  attack.expectRevert("live: the player publishes it", await tryAs(wallet.address, "publish", [liveId]), ["NotRevealed"]);
  attack.expectRevert("live: a stranger publishes it", await tryAs(stranger, "publish", [liveId]), ["NotPlayer"]);
  attack.expectRevert("live: anyone claims a payout", await tryAs(stranger, "claimPayout", [liveId]), ["NoPayoutPending"]);
  const ownFinish = await tryAs(wallet.address, "finish", [liveId]);
  attack.check(!ownFinish.reverted, "live -> finished by the player is allowed at any time (eth_call, not sent)", ownFinish.reverted ? ownFinish.detail : "");

  // Finished, reveal not yet requested. The whole-balance hunt is used the first time. Later scripts reveal the
  // wallet's finished hunts one by one, so on a later run another finished hunt of the wallet stands in.
  let finished = await ensureHunt(c, "UW", { finished: true });
  if ((await huntOf(chain, BigInt(finished.huntId))).stage !== "Finished") {
    for (const other of Object.values(c.journal.hunts)) {
      if (other.finish && (await huntOf(chain, BigInt(other.huntId))).stage === "Finished") {
        finished = other;
        break;
      }
    }
  }
  const finishedId = BigInt(finished.huntId);
  const finishedState = await huntOf(chain, finishedId);
  const delay = await chain.read<bigint>(scope.game, gameAbi, "revealDelay");
  attack.note(`finished: hunt ${finishedId} (${finished.kind}), finished at block ${finishedState.finishBlock}, reveal allowed from ${finishedState.finishBlock + delay}`);
  attack.check(finishedState.stage === "Finished", `hunt ${finishedId} is finished and its reveal has not been requested`);
  attack.expectRevert("finished: the player digs it", await tryAs(wallet.address, "dig", [finishedId, anyHandle, "0x01"]), ["NotLive"]);
  attack.expectRevert("finished: the player finishes it again", await tryAs(wallet.address, "finish", [finishedId]), ["NotLive"]);
  attack.expectRevert("finished: a stranger finishes it again", await tryAs(stranger, "finish", [finishedId]), ["NotLive"]);
  attack.expectRevert("finished: anyone claims a payout that was not deferred", await tryAs(stranger, "claimPayout", [finishedId]), ["NoPayoutPending"]);
  attack.expectRevert("finished: anyone confirms a reveal that was not requested", await tryAs(stranger, "confirmReveal", [finishedId, 0, "0x"]), ["NotRevealRequested"]);
  attack.expectRevert("finished: the player publishes before the reveal is requested", await tryAs(wallet.address, "publish", [finishedId]), ["NotRevealed"]);
  if (head >= finishedState.finishBlock + delay) {
    const due = await tryAs(stranger, "requestReveal", [finishedId]);
    attack.check(!due.reverted, "finished -> reveal requested by anyone is allowed once the delay has passed (eth_call, not sent)", due.reverted ? due.detail : "");
    const early = await chain.call(stranger, game("requestReveal", [finishedId]), finishedState.finishBlock + delay - 1n).catch(() => undefined);
    if (early !== undefined) attack.expectRevert(`finished: anyone requests the reveal at block ${finishedState.finishBlock + delay - 1n}, one before the delay ends (eth_call pinned to that block)`, early, ["RevealTooEarly"]);
    else attack.note("the RPC no longer has the state one block before the delay ended; C1.5's script and the fork test cover that block");
  } else {
    attack.expectRevert("finished: anyone requests the reveal before the delay has passed", await tryAs(stranger, "requestReveal", [finishedId]), ["RevealTooEarly"]);
  }

  // Reveal requested, not yet confirmed. The unpaid hunt is used the first time. Once it is revealed, a spare
  // hunt of the wallet takes its place: one already waiting in that stage, or a finished spare whose reveal
  // is requested here. The hunt used for the finished stage above is never taken.
  let requested = await ensureRevealRequested(c, await ensureHunt(c, "U4", { finished: true }));
  if ((await huntOf(chain, BigInt(requested.huntId))).stage !== "RevealRequested") {
    const spares = Object.values(c.journal.hunts).filter((h) => h.kind.startsWith("S") && h.finish && h.huntId !== finished.huntId);
    const stages = await Promise.all(spares.map(async (h) => (await huntOf(chain, BigInt(h.huntId))).stage));
    const waiting = spares.find((_, i) => stages[i] === "RevealRequested");
    const ready = spares.find((_, i) => stages[i] === "Finished");
    if (waiting) requested = waiting;
    else if (ready) requested = await ensureRevealRequested(c, ready);
  }
  const requestedId = BigInt(requested.huntId);
  const requestedState = await huntOf(chain, requestedId);
  attack.note(`reveal requested: hunt ${requestedId} (${requested.kind})${requested.reveal ? `, ${attack.tx("requestReveal", requested.reveal.tx)}` : ""}`);
  if (requestedState.stage === "RevealRequested") {
    attack.expectRevert("reveal requested: the player digs it", await tryAs(wallet.address, "dig", [requestedId, anyHandle, "0x01"]), ["NotLive"]);
    attack.expectRevert("reveal requested: the player finishes it", await tryAs(wallet.address, "finish", [requestedId]), ["NotLive"]);
    attack.expectRevert("reveal requested: anyone requests the reveal a second time", await tryAs(stranger, "requestReveal", [requestedId]), ["NotFinished"]);
    attack.expectRevert("reveal requested: a stranger publishes it", await tryAs(stranger, "publish", [requestedId]), ["NotPlayer"]);
    attack.expectRevert("reveal requested: the owner publishes it", await tryAs(scope.deployer, "publish", [requestedId]), ["NotPlayer"]);
    attack.expectRevert("reveal requested: anyone claims a payout", await tryAs(stranger, "claimPayout", [requestedId]), ["NoPayoutPending"]);
    const noProof = await tryAs(stranger, "confirmReveal", [requestedId, 0, "0x"]);
    attack.check(noProof.reverted, "reveal requested: a confirmation with no proof is refused", noProof.reverted ? `reverted ${noProof.detail}` : "it went through");
    const publish = await tryAs(wallet.address, "publish", [requestedId]);
    attack.check(!publish.reverted, "publish by the player is allowed once the reveal is requested (eth_call, not sent)", publish.reverted ? publish.detail : "");
  } else {
    attack.untested("the reveal-requested stage", `hunt ${requestedId} is ${requestedState.stage}`);
  }

  // Revealed: a hunt another team wallet played, with the genuine proof its confirmation used.
  const reveals = await chain.gameLogs<{ transactionHash: Hex; args: { huntId: bigint } }>("event TreasureRevealed(uint256 indexed huntId, uint8 square)", head);
  const first = reveals[0];
  if (first === undefined) {
    attack.untested("the revealed stage", "no hunt has been revealed on this game yet");
  } else {
    const revealedId = first.args.huntId;
    const revealedState = await huntOf(chain, revealedId);
    const tx = await chain.publicClient.getTransaction({ hash: first.transactionHash });
    const decoded = decodeFunctionData({ abi: gameAbi, data: tx.input });
    const [, square, proof] = decoded.args as [bigint, number, Hex];
    attack.note(`revealed: hunt ${revealedId} of ${revealedState.player}, treasure 0x${revealedState.clearTreasure.toString(16)}, confirmed in tx ${first.transactionHash}`);
    attack.expectRevert("revealed: the genuine confirmation sent a second time, same square and proof", await tryAs(stranger, "confirmReveal", [revealedId, square, proof]), ["NotRevealRequested"]);
    attack.expectRevert("revealed: a second confirmation with a different square", await tryAs(stranger, "confirmReveal", [revealedId, (square + 1) % 256, proof]), ["NotRevealRequested"]);
    attack.expectRevert("revealed: anyone requests the reveal again", await tryAs(stranger, "requestReveal", [revealedId]), ["NotFinished"]);
    attack.expectRevert("revealed: its player digs it (eth_call from their address)", await tryAs(revealedState.player, "dig", [revealedId, anyHandle, "0x01"]), ["NotLive"]);
    attack.expectRevert("revealed: its player finishes it (eth_call from their address)", await tryAs(revealedState.player, "finish", [revealedId]), ["NotLive"]);
    attack.expectRevert("revealed: a stranger publishes it", await tryAs(stranger, "publish", [revealedId]), ["NotPlayer"]);
    if (revealedState.published) attack.expectRevert("revealed and published: its player publishes it again (eth_call from their address)", await tryAs(revealedState.player, "publish", [revealedId]), ["AlreadyPublished"]);
    if (requestedState.stage === "RevealRequested") {
      // That genuine proof, pointed at the wallet's own hunt whose reveal is requested: a valid proof for another hunt.
      const borrowed = await tryAs(stranger, "confirmReveal", [requestedId, square, proof]);
      attack.check(borrowed.reverted, `a genuine proof for hunt ${revealedId}'s treasure does not confirm hunt ${requestedId}`, borrowed.reverted ? `reverted ${borrowed.detail}` : "IT WENT THROUGH");
    }
  }

  console.log("");
  await runFork(attack, c, "C4_Transitions", {
    test_C4_2_digWindowClosesAndAStrangerMayFinishOnTheSameBlock: "a dig on the deadline block, and a stranger's finish one block before it: the dig window closes and the stranger's finish opens on the same block, never both",
    test_C4_2_thePlayerMayFinishAtAnyTime: "HELD the player may finish at once with no digs, and long after the dig window",
    test_C1_5_theTreasureGoesPublicOnlyFromFinishPlus96: "requestReveal on each of the 96 blocks from the finish, a publish before it, three forged confirmations, a stranger's publish and a second publish",
    test_C1_5_theConstructorRefusesADelayOf95: "building the game with a reveal delay of 95 blocks",
  });
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
