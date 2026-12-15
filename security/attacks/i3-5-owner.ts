// I3.5, I3.6: the island's owner can stop new books and new rounds and return a stray plain ERC-20. The
// owner cannot move a pot, touch a book or a round, or read a secret, and there is no bank to drain.
// How it could fail: an owner-only path that pays out, closes a round, opens a value, or a function nobody
// listed. Live eth_calls sent as the owner's address (an eth_call needs no signature, so the owner's key is
// never used) and as a stranger. Nothing is sent.
import { type Address, toHex } from "viem";
import { aclAbi } from "./lib/chain.js";
import { openCampaign } from "./lib/campaign.js";
import { bookOf, island, readIsland, roundHandles } from "./lib/island.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("I3.5", "i3-5-owner", "the island's owner can pause new books and return stray tokens, nothing else");
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const SIGNATURE_ERRORS = ["KMSInvalidSigner", "InvalidKMSSignatures", "EmptyDecryptionProof", "DeserializingDecryptionProofFail", "KMSZeroSignature"];
const WRITES = ["acceptOwnership", "claimPayout", "confirmReveal", "dig", "onConfidentialTransferReceived", "openRound", "pause", "publish", "requestReveal", "rescueERC20", "settle", "sponsor", "transferOwnership", "unpause"];

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope } = chain;
  const owner = scope.deployer;
  const stranger = chain.throwaway().account.address;
  const liveOwner = await readIsland<Address>(chain, "owner");
  attack.check(liveOwner.toLowerCase() === owner.toLowerCase(), "the island's owner is the deployer address in the deployment record", owner);

  const writes = chain.islandAbi.filter((item) => item.type === "function" && item.stateMutability !== "view" && item.stateMutability !== "pure").map((item) => (item as { name: string }).name).sort();
  attack.check(JSON.stringify(writes) === JSON.stringify([...WRITES].sort()), `the island has exactly ${WRITES.length} functions that can change state, and none of them withdraws: ${writes.join(", ")}`);

  // The pots.
  attack.expectRevert("the owner rescuing cUSDT (the pots) to itself", await chain.call(owner, island(chain, "rescueERC20", [scope.cusdt, owner, 1n])), ["CusdtNotRescuable"]);
  attack.expectRevert("the owner rescuing cUSDT with amount zero", await chain.call(owner, island(chain, "rescueERC20", [scope.cusdt, owner, 0n])), ["CusdtNotRescuable"]);
  attack.expectRevert("the owner rescuing mock USDT the island does not hold", await chain.call(owner, island(chain, "rescueERC20", [scope.usdt, owner, 1n])), ["ERC20InsufficientBalance", "SafeERC20FailedOperation"]);
  attack.expectRevert("the owner rescuing to the zero address", await chain.call(owner, island(chain, "rescueERC20", [scope.usdt, ZERO_ADDRESS, 0n])), ["ZeroRecipient"]);
  attack.expectRevert("the owner renouncing ownership", await chain.call(owner, island(chain, "renounceOwnership")), ["RenounceDisabled"]);
  attack.expectRevert("the owner claiming a payout for the open round", await chain.call(owner, island(chain, "claimPayout", [await readIsland<bigint>(chain, "openRoundId")])), ["NoPayoutPending"]);

  // A round and a book that are not the owner's.
  const roundId = await readIsland<bigint>(chain, "openRoundId");
  const count = Number(await readIsland<number>(chain, "bookCount"));
  attack.expectRevert("the owner opening a second round while one is open", await chain.call(owner, island(chain, "openRound")), ["RoundAlreadyOpen"]);
  attack.expectRevert("the owner requesting the reveal of the open round", await chain.call(owner, island(chain, "requestReveal", [roundId])), ["NotSettled"]);
  attack.expectRevert("the owner confirming a reveal of the open round", await chain.call(owner, island(chain, "confirmReveal", [roundId, 0, "0x"])), ["NotRevealRequested"]);
  if (count > 0) {
    const book = await bookOf(chain, count);
    attack.note(`newest book: ${count}, of ${book.player}, round ${book.roundId}`);
    attack.expectRevert("the owner digging with a player's book", await chain.call(owner, island(chain, "dig", [count, toHex(1, { size: 32 }), "0x01"])), ["NotPlayer"]);
    attack.expectRevert("the owner publishing a player's book", await chain.call(owner, island(chain, "publish", [count])), ["NotPlayer"]);
    // Books are numbered in the order they are bought, so the open round has a book only when the newest
    // book is one. A settle acts on a book of the open round; without one there is nothing to aim it at.
    const made = island(chain, "settle", [count, 0, count, "0x"]);
    if (book.roundId === roundId) {
      attack.expectRevert(
        `the owner settling open round ${roundId} with a made-up winner and no proof`,
        await chain.call(owner, made),
        book.digs === 0 ? ["NoSuchDig"] : SIGNATURE_ERRORS,
      );
    } else {
      attack.untested(`the owner settling open round ${roundId} with a made-up winner`, "the open round has no book yet, so a settle has nothing to act on");
      attack.expectRevert(`the owner settling round ${book.roundId}, already closed, a second time through its newest book`, await chain.call(owner, made), ["RoundNotOpen"]);
    }
  } else {
    attack.untested("the owner against a player's book", "no book has been bought on this island yet");
  }
  attack.expectRevert("the owner calling the cUSDT hook directly to mint itself a book", await chain.call(owner, island(chain, "onConfidentialTransferReceived", [owner, owner, toHex(0, { size: 32 }), "0x"])), ["NotToken"]);

  // The owner's access to secrets, on Zama's access list.
  const { treasure } = await roundHandles(chain, roundId);
  const [onList, isPublic] = await Promise.all([
    chain.read<boolean>(scope.hosts.acl, aclAbi, "persistAllowed", [treasure, owner]),
    chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [treasure]),
  ]);
  attack.check(!onList && !isPublic, "the owner is not on the access list of the open round's treasure, and it is not public");

  // What the owner may do, and a stranger may not.
  const paused = await readIsland<boolean>(chain, "paused");
  const pause = await chain.call(owner, island(chain, paused ? "unpause" : "pause"));
  attack.check(!pause.reverted, `the owner's ${paused ? "unpause" : "pause"} would go through (eth_call only, nothing sent)`, pause.reverted ? pause.detail : "");
  for (const [name, args] of [["pause", []], ["unpause", []], ["transferOwnership", [stranger]], ["rescueERC20", [scope.usdt, stranger, 0n]]] as const) {
    attack.expectRevert(`a stranger calling ${name}`, await chain.call(stranger, island(chain, name, args)), ["OwnableUnauthorizedAccount"]);
  }
  attack.expectRevert("a stranger accepting an ownership nobody offered", await chain.call(stranger, island(chain, "acceptOwnership")), ["OwnableUnauthorizedAccount"]);

  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
