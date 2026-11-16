// C3.9: no contract uses tx.origin or treats "has code" as "is a contract": with sponsored gas every
// player's address has code and tx.origin is the bundler.
// How it could fail: a check on tx.origin would pay or credit the bundler instead of the player; a check on
// code size would lock out every sponsored wallet. Three kinds of evidence, all read from the chain: the
// live bytecode has no ORIGIN instruction; a hunt whose transactions were sent by a bundler was credited
// to the player, not the sender; and that player's address had code. Sends nothing.
import { type Address, type Hex, isAddressEqual, parseAbiItem } from "viem";
import { openChain } from "./lib/chain.js";
import { huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.9", "c3-9-no-origin", "the game never looks at tx.origin or at whether a player has code");

function instructions(code: Buffer): number[] {
  const ops: number[] = [];
  for (let i = 0; i < code.length; ) {
    const op = code[i]!;
    ops.push(op);
    i += op >= 0x60 && op <= 0x7f ? op - 0x5e : 1;
  }
  return ops;
}

async function main(): Promise<void> {
  const chain = await openChain();
  const { scope, gameAbi } = chain;
  for (const [name, address] of [["SoloHunt", scope.game], ["Outfitter", scope.outfitter]] as const) {
    const code = await chain.publicClient.getCode({ address });
    const ops = instructions(Buffer.from((code ?? "0x").slice(2), "hex"));
    const origin = ops.filter((op) => op === 0x32).length;
    const codehash = ops.filter((op) => op === 0x3f).length;
    attack.check(origin === 0, `${name}: the live bytecode has no ORIGIN instruction, so it cannot read tx.origin`, `${ops.length} instructions scanned`);
    attack.check(codehash === 0, `${name}: the live bytecode has no EXTCODEHASH instruction`, "EXTCODESIZE does appear, as the compiler's own check that a called contract exists; the source has no code-size test of a player");
  }

  // A hunt played through a bundler: the transaction's sender is not the player.
  const head = await chain.head();
  type Log = { transactionHash: Hex; args: { huntId: bigint; player: Address } };
  const starts = (await chain.publicClient.getLogs({
    address: scope.game,
    event: parseAbiItem("event HuntStarted(uint256 indexed huntId, address indexed player)"),
    fromBlock: scope.gameBlock,
    toBlock: head,
  })) as unknown as Log[];
  let sponsored: { huntId: bigint; player: Address; sender: Address; tx: Hex } | undefined;
  for (const log of starts) {
    const tx = await chain.publicClient.getTransaction({ hash: log.transactionHash });
    if (!isAddressEqual(tx.from, log.args.player)) {
      sponsored = { huntId: log.args.huntId, player: log.args.player, sender: tx.from, tx: log.transactionHash };
      break;
    }
  }
  if (sponsored === undefined) {
    attack.untested("a hunt sent by someone other than its player", "every hunt on this game so far was sent by its own player");
  } else {
    const state = await huntOf(chain, sponsored.huntId);
    attack.check(
      isAddressEqual(state.player, sponsored.player) && !isAddressEqual(state.player, sponsored.sender),
      `hunt ${sponsored.huntId} was started in a transaction sent by ${sponsored.sender} (a bundler), and the game stored ${state.player} as its player, not the sender`,
      `tx ${sponsored.tx}`,
    );
    const playerCode = await chain.publicClient.getCode({ address: sponsored.player });
    const hasCode = playerCode !== undefined && playerCode !== "0x";
    attack.check(
      hasCode && state.digs > 0 && state.stage !== "Live",
      `that player's address has code (${hasCode ? (playerCode!.length - 2) / 2 : 0} bytes) and its hunt was dug ${state.digs} times and finished, so having code locks nobody out`,
      `stage ${state.stage}`,
    );
    const finishes = (await chain.publicClient.getLogs({
      address: scope.game,
      event: parseAbiItem("event HuntFinished(uint256 indexed huntId, address indexed player, bool payoutDeferred)"),
      args: { huntId: sponsored.huntId },
      fromBlock: scope.gameBlock,
      toBlock: head,
    })) as unknown as { args: { player: Address } }[];
    attack.check(finishes.length === 1 && isAddressEqual(finishes[0]!.args.player, sponsored.player), "its finish named the player as the one paid, not the bundler");
  }
  attack.note("the fork test for C1.2 has a contract as the player: it starts, digs and finishes like any other.");
  void gameAbi;
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
