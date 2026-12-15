// C6.1 on the island: for a given call, whether it succeeds, which events it emits and how much gas it uses
// are the same for every treasure, square, clue and counted flag. On the island the marker and the pot are
// public by design, so what must not show is everything else: where a player dug, what clue came back, and
// whether a dig was the winning one before the marker says so.
// How it could fail: a hit that costs more gas than a miss, a counted book whose digs look different from a
// free book's, an entry whose trace shows whether the fee was exact. This measures it on the live chain:
// every dig and every entry the island has seen, read from its own events and receipts. Sends nothing.
import { type Hex, type TransactionReceipt, isAddressEqual, toEventSelector } from "viem";
import { cusdtAbi } from "./lib/chain.js";
import { openCampaign } from "./lib/campaign.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C6.1", "i6-1-shape", "on the island a dig's and an entry's public shape does not depend on any secret");
const VERIFY_INPUT = toEventSelector("VerifyInput(address,bytes32,address,bytes,uint8,bytes32)").toLowerCase();

type Sample = {
  kind: "dig" | "entry";
  label: string;
  tx: Hex;
  block: bigint;
  gasUsed: bigint;
  zeros: number;
  nonzeros: number;
  bytes: number;
  shape: string;
  direct: boolean;
  firstInBlock: boolean;
  /** A public difference in what the token does, compared apart: an entry that is the first cUSDT the island or the payer ever held. Empty otherwise. */
  variant: string;
};

function shapeOf(receipt: TransactionReceipt): string {
  return receipt.logs.map((log) => `${log.address.toLowerCase().slice(0, 8)}:${(log.topics[0] ?? "").slice(0, 10)}:${log.topics.length}:${(log.data.length - 2) / 2}`).join("|");
}

/** Gas left once the calldata bytes are paid for: 4 per zero byte and 16 per other byte, plus the flat 21,000. */
function executionGas(s: Sample): bigint {
  return s.gasUsed - 21_000n - 4n * BigInt(s.zeros) - 16n * BigInt(s.nonzeros);
}

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, publicClient } = chain;
  const head = await chain.head();
  type Seen = { transactionHash: Hex; args: { bookId: number; digIndex?: number } };
  const dug = await chain.logs<Seen>(scope.island, "event Dug(uint256 indexed roundId, uint32 indexed bookId, uint8 digIndex, bytes32 clue, bytes32 marker)", head);
  const bought = await chain.logs<Seen>(scope.island, "event BookBought(uint256 indexed roundId, uint32 indexed bookId, address indexed player, bytes32 pot)", head);
  attack.note(`the island has seen ${bought.length} entries and ${dug.length} digs up to block ${head}`);

  const samples: Sample[] = [];
  const seen = new Map<string, number>();
  for (const [kind, logs] of [["dig", dug], ["entry", bought]] as const) {
    for (const log of logs) {
      seen.set(log.transactionHash, (seen.get(log.transactionHash) ?? 0) + 1);
    }
    for (const log of logs) {
      // A transaction that carries several digs or entries (a contract player, a bundle) is not one call.
      if (seen.get(log.transactionHash) !== 1) continue;
      const [tx, receipt] = await Promise.all([publicClient.getTransaction({ hash: log.transactionHash }), publicClient.getTransactionReceipt({ hash: log.transactionHash })]);
      const bytes = Buffer.from(tx.input.slice(2), "hex");
      const zeros = bytes.filter((b) => b === 0).length;
      const target = kind === "dig" ? scope.island : scope.cusdt;
      // Whether an earlier transaction in the same block already ran a metered operation on Zama's executor:
      // a public fact about the block, read from the executor's own logs. Checking an input is not metered.
      const blockLogs = await publicClient.getLogs({ address: scope.hosts.executor, blockHash: receipt.blockHash });
      const firstInBlock = !blockLogs.some(
        (entry) => entry.transactionIndex !== null && entry.transactionIndex < receipt.transactionIndex && entry.topics[0]?.toLowerCase() !== VERIFY_INPUT,
      );
      // cUSDT logs one more step when a balance is created than when it is added to. Whether an address
      // held cUSDT before a transaction is public: its balance handle at the block before is zero or not.
      let variant = "";
      if (kind === "entry") {
        const before = receipt.blockNumber - 1n;
        const [islandHeld, payerHeld] = await Promise.all(
          [scope.island, tx.from].map((holder) => chain.read<Hex>(scope.cusdt, cusdtAbi, "confidentialBalanceOf", [holder], before)),
        );
        if (BigInt(islandHeld!) === 0n) variant = ", the first cUSDT the island ever received";
        else if (BigInt(payerHeld!) === 0n) variant = ", from a payer that never held cUSDT";
      }
      samples.push({
        kind,
        label: kind === "dig" ? `book ${log.args.bookId} dig ${Number(log.args.digIndex ?? 0) + 1}` : `book ${log.args.bookId}`,
        tx: log.transactionHash,
        block: receipt.blockNumber,
        gasUsed: receipt.gasUsed,
        zeros,
        nonzeros: bytes.length - zeros,
        bytes: bytes.length,
        shape: shapeOf(receipt),
        direct: tx.to !== null && isAddressEqual(tx.to, target),
        firstInBlock,
        variant,
      });
    }
  }

  for (const kind of ["dig", "entry"] as const) {
    const direct = samples.filter((s) => s.kind === kind && s.direct);
    if (direct.length < 2) {
      attack.untested(`${kind} shape`, `only ${direct.length} ${kind} sent straight from a wallet so far`);
      continue;
    }
    // Calldata length is public and differs between an encrypted fee and a bare zero handle: compared apart.
    const byLength = new Map<string, Sample[]>();
    for (const s of direct) byLength.set(`${s.bytes} bytes of calldata${s.variant}`, [...(byLength.get(`${s.bytes} bytes of calldata${s.variant}`) ?? []), s]);
    for (const [length, group] of byLength) {
      for (const s of group) console.log(`  ${kind} ${s.label}: gas used ${s.gasUsed}, calldata ${s.zeros} zero + ${s.nonzeros} other bytes, execution ${executionGas(s)}, ${s.firstInBlock ? "first" : "not first"} metered call in its block  ${s.tx}`);
      if (group.length < 2) {
        attack.note(`${kind} (${length}): only one so far, nothing to compare it with`);
        continue;
      }
      const shapes = new Set(group.map((s) => s.shape));
      attack.check(shapes.size === 1, `${kind} (${length}): all ${group.length} emitted the same sequence of events, same emitters, same topics, same data sizes (${group[0]!.shape.split("|").length} events each)`, group.map((s) => s.label).join(", "));
      const gas = [...new Set(group.map((s) => executionGas(s)))].sort((a, b) => (a < b ? -1 : 1));
      const spread = gas.at(-1)! - gas[0]!;
      if (kind === "dig") {
        // Zama's meter writes one per-block counter on the first metered transaction of a block: a public
        // step that follows the block, not the dig. Within each side of it every dig must cost the same.
        for (const first of [true, false]) {
          const part = group.filter((s) => s.firstInBlock === first);
          if (part.length === 0) continue;
          const values = new Set(part.map((s) => executionGas(s).toString()));
          attack.check(values.size === 1, `dig (${length}), ${first ? "first" : "not the first"} metered call in its block: all ${part.length} used exactly the same execution gas, ${[...values].join(" / ")}`, part.map((s) => s.label).join(", "));
        }
      } else {
        for (const first of [true, false]) {
          const part = group.filter((s) => s.firstInBlock === first);
          if (part.length < 2) continue;
          const values = new Set(part.map((s) => executionGas(s).toString()));
          attack.check(values.size === 1, `entry (${length}), ${first ? "first" : "not the first"} metered call in its block: all ${part.length} used exactly the same execution gas, ${[...values].join(" / ")}`, part.map((s) => s.label).join(", "));
        }
        attack.note(`entry (${length}): execution gas seen ${gas.join(", ")} (spread ${spread})`);
      }
    }
  }
  attack.note("what this does not show: which of these digs were hits. The marker says so in public for counted books, by design; the point here is that nothing else in the transaction does.");
  attack.note("nor does it say which of the entries compared were counted: this script opens no pot. A counted entry and an uncounted one are compared on the mock stack, where they use the same compute (npm run measure:island), and on a fork of Sepolia, where Zama's real token emits the same events for both (test_entryTraceIsTheSameForAnExactAndAWrongFee).");

  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
