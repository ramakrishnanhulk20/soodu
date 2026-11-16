// C3.7: the owner cannot touch a started hunt. Pause blocks only new starts. There is no withdrawal
// function. The owner can return a plain ERC-20 sent by mistake, and that function refuses cUSDT.
// How it could fail: an owner-only path that moves the bank, closes or opens someone's hunt, or reads a
// secret. Live eth_calls sent as the owner's address (an eth_call needs no signature, so the owner's key is
// never used) and as a stranger. What pause does to a running hunt is tested on a local fork.
import { type Address, toHex } from "viem";
import { liveHuntWithDigs, openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.7", "c3-7-owner", "the owner can pause new starts and return stray tokens, nothing else");
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  const owner = scope.deployer;
  const stranger = chain.throwaway().account.address;
  const game = (functionName: string, args: readonly unknown[] = []) => ({ address: scope.game, abi: gameAbi, functionName, args });
  const liveOwner = await chain.read<Address>(scope.game, gameAbi, "owner");
  attack.check(liveOwner.toLowerCase() === owner.toLowerCase(), "the owner is the deployer address in the deployment record", owner);

  // The bank.
  attack.expectRevert("the owner rescuing cUSDT (the bank) to itself", await chain.call(owner, game("rescueERC20", [scope.cusdt, owner, 1n])), ["CusdtNotRescuable"]);
  attack.expectRevert("the owner rescuing cUSDT with amount zero", await chain.call(owner, game("rescueERC20", [scope.cusdt, owner, 0n])), ["CusdtNotRescuable"]);
  attack.expectRevert("the owner rescuing mock USDT the game does not hold", await chain.call(owner, game("rescueERC20", [scope.usdt, owner, 1n])), ["ERC20InsufficientBalance", "SafeERC20FailedOperation"]);
  const viaAcl = await chain.call(owner, game("rescueERC20", [scope.hosts.acl, owner, 1n]));
  attack.check(viaAcl.reverted, "the owner pointing the rescue at Zama's access list instead of a token gets a revert", viaAcl.reverted ? viaAcl.detail : "it went through");
  const viaOutfitter = await chain.call(owner, game("rescueERC20", [scope.outfitter, owner, 1n]));
  attack.check(viaOutfitter.reverted, "the owner pointing the rescue at the Outfitter gets a revert", viaOutfitter.reverted ? viaOutfitter.detail : "it went through");
  attack.expectRevert("the owner rescuing to the zero address", await chain.call(owner, game("rescueERC20", [scope.usdt, ZERO_ADDRESS, 0n])), ["ZeroRecipient"]);
  attack.expectRevert("the owner renouncing ownership", await chain.call(owner, game("renounceOwnership")), ["RenounceDisabled"]);

  // A started hunt.
  // Any live hunt will do for calls made as the owner: the wallet's own if it has one, else another
  // player's that is still inside its dig window, else a spare one the wallet starts.
  let liveId = await chain.read<bigint>(scope.game, gameAbi, "liveHuntOf", [chain.wallet.address]);
  let whose = "the security wallet";
  if (liveId === 0n) {
    const [count, head, window] = await Promise.all([
      chain.read<bigint>(scope.game, gameAbi, "huntCount"),
      chain.head(),
      chain.read<bigint>(scope.game, gameAbi, "digWindow"),
    ]);
    for (let id = count; id >= 1n && liveId === 0n; id--) {
      const state = await huntOf(chain, id);
      if (state.stage === "Live" && head + 5n < state.startBlock + window) {
        liveId = id;
        whose = `another player (${state.player})`;
      }
    }
  }
  if (liveId === 0n) liveId = BigInt((await liveHuntWithDigs(c)).huntId);
  attack.note(`live hunt used: ${liveId}, of ${whose}`);
  attack.expectRevert("the owner finishing a player's live hunt", await chain.call(owner, game("finish", [liveId])), ["NotYetFinishable"]);
  attack.expectRevert("the owner digging a player's live hunt", await chain.call(owner, game("dig", [liveId, toHex(1, { size: 32 }), "0x01"])), ["NotPlayer"]);
  attack.expectRevert("the owner publishing a player's hunt", await chain.call(owner, game("publish", [liveId])), ["NotPlayer"]);
  attack.expectRevert("the owner requesting the reveal of a live hunt", await chain.call(owner, game("requestReveal", [liveId])), ["NotFinished"]);
  attack.expectRevert("the owner claiming a payout", await chain.call(owner, game("claimPayout", [liveId])), ["NoPayoutPending"]);

  // Which functions are the owner's at all: every state-changing function is called as a stranger with
  // empty arguments, and the ones that answer "not the owner" are listed.
  const ownerOnly: string[] = [];
  for (const item of gameAbi) {
    if (item.type !== "function" || item.stateMutability === "view" || item.stateMutability === "pure") continue;
    const args = item.inputs.map((input) => {
      if (input.type === "address") return stranger;
      if (input.type.startsWith("uint")) return 0n;
      if (input.type === "bytes") return "0x";
      if (input.type === "bytes32") return toHex(0, { size: 32 });
      return stranger;
    });
    const outcome = await chain.call(stranger, game(item.name, args));
    if (outcome.reverted && outcome.name === "OwnableUnauthorizedAccount") ownerOnly.push(item.name);
  }
  // acceptOwnership answers the same way to anyone who is not the pending owner: it is how a new owner
  // takes over after transferOwnership, not a power of its own.
  attack.check(
    ownerOnly.sort().join(",") === ["acceptOwnership", "pause", "rescueERC20", "transferOwnership", "unpause"].join(","),
    "exactly four functions are the owner's: pause, unpause, rescueERC20 and transferOwnership, plus acceptOwnership for an owner-to-be. None of them moves cUSDT or names a hunt",
    ownerOnly.join(", "),
  );
  for (const name of ownerOnly) attack.refused(`a stranger calling ${name}`, "reverted OwnableUnauthorizedAccount");
  const pending = await chain.read<Address>(scope.game, gameAbi, "pendingOwner");
  attack.check(BigInt(pending) === 0n, "no ownership transfer is waiting to be accepted", pending);
  attack.note("recon.ts shows the live dispatcher answers only the audited ABI's functions, so there is no hidden withdrawal.");

  console.log("");
  await runFork(
    attack,
    c,
    "C3_7_Owner",
    {
      test_C3_7_pauseStopsOnlyNewStartsAndTheOwnerCannotTouchAHunt:
        "the owner pausing and then trying to finish, dig, publish and claim on a player's hunt and to rescue cUSDT; while paused a dig, a top-up, a finish with its payout, a reveal request and a publish all still work, and only a new start is refused",
    },
    { isolate: true },
  );
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
