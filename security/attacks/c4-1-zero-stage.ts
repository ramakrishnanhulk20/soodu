// C4.1: the zero stage means "does not exist". Every function given a huntId never created reverts.
// How it could fail: a never-created hunt looks live because its stage defaults to zero, so someone digs,
// finishes or reveals it. Live eth_calls on ids that were never created, from the wallet, a stranger and
// the zero address (the stored player of an empty record). Sends nothing.
import { type Address, toHex } from "viem";
import { openChain } from "./lib/chain.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C4.1", "c4-1-zero-stage", "a hunt that was never created cannot be touched");

async function main(): Promise<void> {
  const chain = await openChain();
  const { scope, gameAbi } = chain;
  const count = await chain.read<bigint>(scope.game, gameAbi, "huntCount");
  const ids = [0n, count + 1n, count + 1000n, 2n ** 256n - 1n];
  const zero: Address = "0x0000000000000000000000000000000000000000";
  const callers: [string, Address][] = [["the security wallet", chain.wallet.address], ["a stranger", chain.throwaway().account.address], ["the zero address", zero]];
  const anyHandle = toHex(1, { size: 32 });
  const game = (functionName: string, args: readonly unknown[]) => ({ address: scope.game, abi: gameAbi, functionName, args });
  attack.note(`huntCount is ${count}; ids tried: ${ids.join(", ")}`);
  for (const id of ids) {
    for (const [who, from] of callers) {
      const tag = `hunt ${id > 10n ** 30n ? "2^256-1" : id}, as ${who}`;
      attack.expectRevert(`dig (${tag})`, await chain.call(from, game("dig", [id, anyHandle, "0x01"])), ["NotLive"]);
      attack.expectRevert(`finish (${tag})`, await chain.call(from, game("finish", [id])), ["NotLive"]);
      attack.expectRevert(`claimPayout (${tag})`, await chain.call(from, game("claimPayout", [id])), ["NoPayoutPending"]);
      attack.expectRevert(`requestReveal (${tag})`, await chain.call(from, game("requestReveal", [id])), ["NotFinished"]);
      attack.expectRevert(`confirmReveal (${tag})`, await chain.call(from, game("confirmReveal", [id, 0, "0x"])), ["NotRevealRequested"]);
      // An empty record's player is the zero address, so the zero address passes the player check and must
      // be stopped by the stage check instead.
      attack.expectRevert(`publish (${tag})`, await chain.call(from, game("publish", [id])), from === zero ? ["NotRevealed"] : ["NotPlayer"]);
    }
    attack.expectRevert(`huntOf (hunt ${id > 10n ** 30n ? "2^256-1" : id})`, await chain.call(chain.wallet.address, game("huntOf", [id])), ["UnknownHunt"]);
    attack.expectRevert(`handlesOf (hunt ${id > 10n ** 30n ? "2^256-1" : id})`, await chain.call(chain.wallet.address, game("handlesOf", [id])), ["UnknownHunt"]);
  }
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
