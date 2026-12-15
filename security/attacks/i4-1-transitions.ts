// I4.1 to I4.3, C4.1: the island's state machine. A round goes open, won, reveal requested, revealed and
// nowhere else; one round is open at a time; an id never created does not exist.
// How it could fail: a round or a book that looks alive because its fields default to zero, a transition
// taken out of order, a second open round. Every call here is an eth_call from a stranger's address against
// the live island: nothing is sent.
import { toHex } from "viem";
import { openCampaign } from "./lib/campaign.js";
import { bookOf, island, readIsland, roundOf } from "./lib/island.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("I4.1", "i4-1-transitions", "rounds and books move only along the allowed path, and unknown ids do not exist");
const HANDLE = toHex(1, { size: 32 });

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const stranger = chain.throwaway().account.address;
  const call = (functionName: string, args: readonly unknown[] = []) => chain.call(stranger, island(chain, functionName, args));
  const [rounds, open, books, revealDelay] = await Promise.all([
    readIsland<bigint>(chain, "roundCount"),
    readIsland<bigint>(chain, "openRoundId"),
    readIsland<number>(chain, "bookCount"),
    readIsland<bigint>(chain, "revealDelay"),
  ]);
  const bookCount = Number(books);
  attack.note(`the island has opened ${rounds} round(s), round ${open} is open, ${bookCount} book(s) bought, reveal delay ${revealDelay} blocks`);

  // Ids never created [C4.1].
  for (const id of [0n, rounds + 1n, 2n ** 64n]) {
    attack.expectRevert(`roundOf(${id}), a round never opened`, await call("roundOf", [id]), ["UnknownRound"]);
    attack.expectRevert(`roundHandlesOf(${id})`, await call("roundHandlesOf", [id]), ["UnknownRound"]);
    attack.expectRevert(`requestReveal(${id})`, await call("requestReveal", [id]), ["NotSettled"]);
    attack.expectRevert(`confirmReveal(${id})`, await call("confirmReveal", [id, 0, "0x"]), ["NotRevealRequested"]);
    attack.expectRevert(`claimPayout(${id})`, await call("claimPayout", [id]), ["NoPayoutPending"]);
  }
  for (const id of [0, bookCount + 1, 4_294_967_295]) {
    attack.expectRevert(`bookOf(${id}), a book never bought`, await call("bookOf", [id]), ["UnknownBook"]);
    attack.expectRevert(`bookHandlesOf(${id})`, await call("bookHandlesOf", [id]), ["UnknownBook"]);
    attack.expectRevert(`dig with book ${id}`, await call("dig", [id, HANDLE, "0x01"]), ["UnknownBook"]);
    attack.expectRevert(`publish book ${id}`, await call("publish", [id]), ["UnknownBook"]);
    attack.expectRevert(`settle through book ${id}`, await call("settle", [id, 0, 1, "0x"]), ["UnknownBook"]);
  }

  // One open round [I4.2].
  let openRounds = 0;
  const stages = new Map<string, bigint[]>();
  for (let id = 1n; id <= rounds; id++) {
    const round = await roundOf(chain, id);
    if (round.stage === "Open") openRounds++;
    stages.set(round.stage, [...(stages.get(round.stage) ?? []), id]);
    const closed = round.stage !== "Open";
    const consistent = closed ? round.winningBook !== 0 && round.settleBlock >= round.openBlock && BigInt(round.winner) !== 0n : round.winningBook === 0 && round.settleBlock === 0n && BigInt(round.winner) === 0n;
    if (!consistent) attack.succeeded(`round ${id} is ${round.stage} with winner ${round.winner}, book ${round.winningBook}, settle block ${round.settleBlock}`);
    if (closed) {
      const winner = await bookOf(chain, round.winningBook);
      if (winner.roundId !== id || winner.player.toLowerCase() !== round.winner.toLowerCase()) attack.succeeded(`round ${id}'s winning book ${round.winningBook} belongs to round ${winner.roundId} and ${winner.player}`);
    }
  }
  attack.check(openRounds === (open === 0n ? 0 : 1), `exactly ${open === 0n ? "no" : "one"} round is open: ${[...stages].map(([stage, ids]) => `${stage} ${ids.join(",")}`).join("; ")}`);
  attack.held(`every closed round names a winning book of that same round and that book's player; every open round names none (${rounds} rounds read)`);

  // Transitions out of order [I4.1].
  if (open !== 0n) {
    attack.expectRevert("opening a round while one is open", await call("openRound"), ["RoundAlreadyOpen"]);
    attack.expectRevert("requesting the reveal of the open round", await call("requestReveal", [open]), ["NotSettled"]);
    attack.expectRevert("confirming a reveal of the open round", await call("confirmReveal", [open, 0, "0x"]), ["NotRevealRequested"]);
    attack.expectRevert("claiming the open round's pot", await call("claimPayout", [open]), ["NoPayoutPending"]);
  }
  const head = await chain.head();
  for (const [stage, ids] of stages) {
    const id = ids.at(-1)!;
    const round = await roundOf(chain, id);
    if (stage === "Won") {
      const early = head < round.settleBlock + revealDelay;
      if (early) attack.expectRevert(`requesting the reveal of round ${id} before its delay has passed`, await call("requestReveal", [id]), ["RevealTooEarly"]);
      attack.expectRevert(`confirming a reveal of round ${id} that nobody requested`, await call("confirmReveal", [id, 0, "0x"]), ["NotRevealRequested"]);
      attack.expectRevert(`settling round ${id} again through its winning book`, await call("settle", [round.winningBook, 0, round.winningBook, "0x"]), ["RoundNotOpen"]);
      attack.expectRevert(`digging in round ${id} after its settle`, await chain.call(round.winner, island(chain, "dig", [round.winningBook, HANDLE, "0x01"])), ["RoundNotOpen"]);
      attack.expectRevert(`publishing a book of round ${id} before its reveal`, await chain.call(round.winner, island(chain, "publish", [round.winningBook])), ["NotRevealed"]);
    }
    if (stage === "RevealRequested" || stage === "Revealed") {
      attack.expectRevert(`requesting the reveal of round ${id} a second time`, await call("requestReveal", [id]), ["NotSettled"]);
      attack.expectRevert(`settling round ${id} again through its winning book`, await call("settle", [round.winningBook, 0, round.winningBook, "0x"]), ["RoundNotOpen"]);
    }
    if (stage === "Revealed") attack.expectRevert(`confirming the reveal of round ${id} a second time`, await call("confirmReveal", [id, round.clearTreasure, "0x"]), ["NotRevealRequested"]);
  }
  for (const stage of ["Won", "RevealRequested", "Revealed"]) {
    if (!stages.has(stage)) attack.untested(`calls out of order on a round at stage ${stage}`, "no round is at that stage right now");
  }

  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
