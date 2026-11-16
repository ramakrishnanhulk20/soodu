// C6.1: for a given function and stage, whether a transaction succeeds, which events it emits with which
// clear fields, which calls it makes and how much gas it uses are the same for every treasure, dig, clue,
// paid flag and winnings.
// How it could fail: a hit dig, a paid start or a winning finish that looks different on chain from a miss,
// an unpaid start or a losing finish. The threat model argues gas instead of measuring it; this measures it
// on the live chain. Every start, dig and finish the game has seen is compared: the security wallet's own
// (a paid hunt of six digs and four unpaid hunts) and the hunts other team wallets sent straight to the
// game. A dig's clue is known for the wallet's own hunts and for published hunts.
import { type Hex, type TransactionReceipt, isAddressEqual, parseAbiItem, toEventSelector } from "viem";
import { type Chain } from "./lib/chain.js";
import { ensureHunt, openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { HIT, handlesOf, huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";
import { openPublicly } from "./lib/zama.js";

const attack = new Attack("C6.1", "c6-1-shape", "a transaction's public shape does not depend on any secret");

const VERIFY_INPUT = toEventSelector("VerifyInput(address,bytes32,address,bytes,uint8,bytes32)").toLowerCase();

type Kind = "start" | "dig" | "finish";
type Sample = { kind: Kind; huntId: bigint; label: string; tx: Hex; gasUsed: bigint; zeros: number; nonzeros: number; shape: string; direct: boolean; firstInBlock: boolean };

function shapeOf(receipt: TransactionReceipt): string {
  return receipt.logs.map((log) => `${log.address.toLowerCase().slice(0, 8)}:${(log.topics[0] ?? "").slice(0, 10)}:${log.topics.length}:${(log.data.length - 2) / 2}`).join("|");
}

async function sample(chain: Chain, kind: Kind, huntId: bigint, label: string, tx: Hex): Promise<Sample> {
  const [receipt, sent] = await Promise.all([chain.publicClient.getTransactionReceipt({ hash: tx }), chain.publicClient.getTransaction({ hash: tx })]);
  const bytes = Buffer.from(sent.input.slice(2), "hex");
  const zeros = bytes.filter((b) => b === 0).length;
  const target = kind === "start" ? chain.scope.cusdt : chain.scope.game;
  // Whether an earlier transaction in the same block already ran a metered operation on Zama's executor:
  // a public fact about the block, read from the executor's own logs. Checking an input is not metered,
  // so an earlier transaction that only did that does not count.
  const blockLogs = await chain.publicClient.getLogs({ address: chain.scope.hosts.executor, blockHash: receipt.blockHash });
  const firstInBlock = !blockLogs.some(
    (log) => log.transactionIndex !== null && log.transactionIndex < receipt.transactionIndex && log.topics[0]?.toLowerCase() !== VERIFY_INPUT,
  );
  return {
    kind, huntId, label, tx,
    gasUsed: receipt.gasUsed,
    zeros,
    nonzeros: bytes.length - zeros,
    shape: shapeOf(receipt),
    direct: sent.to !== null && isAddressEqual(sent.to, target),
    firstInBlock,
  };
}

/** Gas left once the calldata bytes are paid for: 4 per zero byte and 16 per other byte, plus the flat 21,000. */
function executionGas(s: Sample): bigint {
  return s.gasUsed - 21_000n - 4n * BigInt(s.zeros) - 16n * BigInt(s.nonzeros);
}

function position(first: boolean): string {
  return first ? "first metered encrypted-compute transaction in its block" : "not the first metered encrypted-compute transaction in its block";
}

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope } = chain;
  const paid = await ensureHunt(c, "P5", { digs: 6 });
  const head = await chain.head();
  const logsOf = async (event: string) =>
    chain.publicClient.getLogs({ address: scope.game, event: parseAbiItem(event) as never, fromBlock: scope.gameBlock, toBlock: head }) as Promise<{ transactionHash: Hex; args: Record<string, unknown> }[]>;
  const [starts, digs, finishes] = await Promise.all([
    logsOf("event HuntStarted(uint256 indexed huntId, address indexed player)"),
    logsOf("event Dug(uint256 indexed huntId, uint8 digIndex, bytes32 clue)"),
    logsOf("event HuntFinished(uint256 indexed huntId, address indexed player, bool payoutDeferred)"),
  ]);

  // What each dig's clue was: from the journal for the wallet's hunts, from a public decryption for published hunts.
  const clueOf = new Map<string, number>();
  const kindOf = new Map<string, string>();
  for (const h of Object.values(c.journal.hunts)) {
    kindOf.set(h.huntId, `${h.kind}, sent ${h.fee}`);
    for (const d of h.digs) clueOf.set(`${h.huntId}:${d.index}`, d.clue);
  }
  const others = [...new Set(digs.map((d) => d.args.huntId as bigint))].filter((id) => !kindOf.has(id.toString()));
  for (const id of others) {
    const state = await huntOf(chain, id);
    if (!state.published) continue;
    const handles = await handlesOf(chain, id);
    const opened = await openPublicly(c.sdk, `public clues of hunt ${id}`, handles.clues.slice(0, state.digs));
    opened.values.forEach((clue, index) => clueOf.set(`${id}:${index}`, Number(clue)));
    kindOf.set(id.toString(), `played by ${state.player.slice(0, 8)}, published`);
  }

  const samples: Sample[] = [];
  for (const log of starts) samples.push(await sample(chain, "start", log.args.huntId as bigint, kindOf.get(String(log.args.huntId)) ?? "another wallet's hunt", log.transactionHash));
  for (const log of digs) {
    const clue = clueOf.get(`${log.args.huntId}:${log.args.digIndex}`);
    const what = clue === undefined ? "clue not known" : clue === HIT ? "HIT (clue 5)" : clue === 7 ? "unpaid (clue 7)" : `miss (clue ${clue})`;
    samples.push(await sample(chain, "dig", log.args.huntId as bigint, `dig ${Number(log.args.digIndex) + 1}, ${what}`, log.transactionHash));
  }
  for (const log of finishes) samples.push(await sample(chain, "finish", log.args.huntId as bigint, kindOf.get(String(log.args.huntId)) ?? "another wallet's hunt", log.transactionHash));

  for (const kind of ["start", "dig", "finish"] as const) {
    const direct = samples.filter((s) => s.kind === kind && s.direct);
    const bundled = samples.filter((s) => s.kind === kind && !s.direct).length;
    console.log("");
    console.log(`${kind}: ${direct.length} transactions sent straight to ${kind === "start" ? "cUSDT" : "the game"}${bundled ? ` (${bundled} more went through a bundler and are left out: a bundle's gas covers more than the call)` : ""}`);
    for (const s of direct) {
      console.log(`  hunt ${s.huntId} ${s.label}: gas used ${s.gasUsed}, calldata ${s.zeros} zero + ${s.nonzeros} other bytes, execution ${executionGas(s)}, ${s.firstInBlock ? "first" : "not first"} in block  ${s.tx}`);
    }
    // A start with no input proof carries different calldata and skips the input check: a public difference.
    const lengths = [...new Set(direct.map((s) => s.zeros + s.nonzeros))];
    for (const length of lengths) {
      const group = direct.filter((s) => s.zeros + s.nonzeros === length);
      const shapes = new Set(group.map((s) => s.shape));
      attack.check(shapes.size === 1, `${kind} (${length} bytes of calldata): all ${group.length} emitted the same sequence of events, same emitters, same topics, same data sizes (${group[0]!.shape.split("|").length} logs)`);
      // Zama's compute meter keeps a per-block counter, so the first encrypted-compute transaction of a
      // block pays 4 gas more than a later one. That depends on the block, never on a secret, so the two
      // positions are compared separately and the step between them is checked.
      const parts = [true, false].map((first) => group.filter((s) => s.firstInBlock === first));
      for (const part of parts) {
        if (part.length === 0) continue;
        const gas = new Set(part.map((s) => executionGas(s).toString()));
        const labels = [...new Set(part.map((s) => s.label.replace(/^dig [1-6], /, "")))].join("; ");
        attack.check(gas.size === 1, `${kind} (${length} bytes of calldata), ${position(part[0]!.firstInBlock)}: all ${part.length} used exactly the same execution gas, ${[...gas].join(" / ")}`, labels);
      }
      if (parts[0]!.length > 0 && parts[1]!.length > 0) {
        const step = executionGas(parts[0]![0]!) - executionGas(parts[1]![0]!);
        attack.check(step === 4n, `${kind}: the one gas difference there is, ${step} gas, is between the first encrypted-compute transaction of a block and any later one`, "it follows the block, not the hunt");
      }
    }
  }

  const digSamples = samples.filter((s) => s.kind === "dig" && s.direct);
  const count = (list: Sample[], word: string): number => list.filter((s) => s.label.includes(word)).length;
  attack.note(`digs compared: ${count(digSamples, "HIT")} hits, ${count(digSamples, "miss")} misses, ${count(digSamples, "unpaid")} on an unpaid hunt, ${count(digSamples, "not known")} with a clue this script could not learn`);
  for (const first of [true, false]) {
    const part = digSamples.filter((s) => s.firstInBlock === first);
    attack.note(`${first ? "first" : "not first"} in block: ${count(part, "HIT")} hits and ${count(part, "miss")} misses, so the 4 gas step does not follow hit or miss`);
  }
  if (count(digSamples, "HIT") === 0) attack.untested("hit against miss", "none of the digs compared was a hit");
  attack.note(`the wallet's paid hunt ${paid.huntId}: ${paid.digs.map((d) => `dig ${d.index + 1} square 0x${d.square.toString(16).padStart(2, "0")} clue ${d.clue}`).join(", ")}`);
  // Which storage slots a dig writes cannot be read from a public RPC, so that part runs on a local fork.
  console.log("");
  await runFork(
    attack,
    c,
    "C6_Shape",
    { test_C6_1_aDigWritesTheSameSlotsWhateverTheSecrets: "HELD two digs in two hunts with different treasures and squares write the same slots of their own hunt record and the same number of access-list slots" },
    { isolate: true },
  );
  attack.note("why gas cannot follow a secret: on chain, Zama's executor only derives handles from handles. No clear value ever reaches the EVM, so no instruction can branch on one.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
