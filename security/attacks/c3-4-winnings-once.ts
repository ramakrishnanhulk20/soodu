// C3.4: winnings are set at most once, on the first hit, and only on a paid hunt.
// How it could fail: a later hit overwriting the first prize with a smaller one (or a second prize being
// added), or an unpaid hunt earning a prize. Live, read as a stranger would: every hunt on the game that
// has been revealed and published has its public winnings compared with the prize for its FIRST hit, and
// hunts that hit again after the first hit (the site re-digs the winning square) show the first prize kept.
// Sends only what it needs to have the wallet's own hunts published.
import { type Address, type Hex, isAddressEqual, toEventSelector } from "viem";
import { ensureConfirmed, ensureHunt, ensurePublished, openCampaign } from "./lib/campaign.js";
import { handlesOf, squareName } from "./lib/hunt.js";
import { allPublished } from "./lib/published.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.4", "c3-4-winnings-once", "the prize is set once, by the first hit, and only on a paid hunt");
const cusdt = (units: bigint): string => (Number(units) / 1e6).toString();

const TOPIC = {
  select: toEventSelector("FheIfThenElse(address,bytes32,bytes32,bytes32,bytes32)").toLowerCase(),
  and: toEventSelector("FheBitAnd(address,bytes32,bytes32,bytes1,bytes32)").toLowerCase(),
  not: toEventSelector("FheNot(address,bytes32,bytes32)").toLowerCase(),
  eq: toEventSelector("FheEq(address,bytes32,bytes32,bytes1,bytes32)").toLowerCase(),
  plain: toEventSelector("TrivialEncrypt(address,uint256,uint8,bytes32)").toLowerCase(),
};

type ExecutorLog = { address: Address; topics: readonly Hex[]; data: Hex };

/**
 * True when, in one dig's logs, the winnings are chosen by a switch equal to
 * (hit AND paid) AND NOT found, where hit is "distance equals 0", paid is the hunt's stored paid handle,
 * and the prize offered is the plain encryption of `prize`.
 */
function winningsGate(logs: readonly ExecutorLog[], executor: Address, game: Address, paid: Hex, prize: bigint): boolean {
  const ops = logs
    .filter((log) => isAddressEqual(log.address, executor) && `0x${(log.topics[1] ?? "").slice(-40)}`.toLowerCase() === game.toLowerCase())
    .map((log) => {
      const words: string[] = [];
      for (let i = 2; i + 64 <= log.data.length; i += 64) words.push(`0x${log.data.slice(i, i + 64)}`.toLowerCase());
      return { topic: (log.topics[0] ?? "").toLowerCase(), words };
    });
  const result = (op: { words: string[] }): string => op.words[op.words.length - 1]!;
  const prizeHandle = ops.find((op) => op.topic === TOPIC.plain && BigInt(op.words[0]!) === prize && BigInt(op.words[1]!) === 5n);
  if (!prizeHandle) return false;
  const select = ops.find((op) => op.topic === TOPIC.select && op.words[1] === result(prizeHandle));
  if (!select) return false;
  const outer = ops.find((op) => op.topic === TOPIC.and && result(op) === select.words[0]);
  if (!outer) return false;
  const inner = ops.find((op) => op.topic === TOPIC.and && (result(op) === outer.words[0] || result(op) === outer.words[1]));
  const notFound = ops.find((op) => op.topic === TOPIC.not && (result(op) === outer.words[0] || result(op) === outer.words[1]));
  if (!inner || !notFound) return false;
  const withPaid = inner.words[0] === paid.toLowerCase() || inner.words[1] === paid.toLowerCase();
  const other = inner.words[0] === paid.toLowerCase() ? inner.words[1] : inner.words[0];
  // hit is an equality test against the plain number 0 (a scalar comparison: the scalar byte is set).
  const hit = ops.find((op) => op.topic === TOPIC.eq && result(op) === other && BigInt(op.words[1]!) === 0n && op.words[2]!.startsWith("0x01"));
  return withPaid && hit !== undefined;
}

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi } = chain;
  for (const [kind, digs] of [["P5", 6], ["U6", 1]] as const) {
    const entry = await ensureHunt(c, kind, { digs, finished: true });
    await ensureConfirmed(c, entry);
    await ensurePublished(c, entry);
  }
  const table = await Promise.all([0n, 1n, 2n, 3n, 4n, 5n].map((index) => chain.read<bigint>(scope.game, gameAbi, "prizeForDig", [index])));
  attack.note(`prize table by dig of the first hit: ${table.map(cusdt).join(", ")} cUSDT`);

  const hunts = await allPublished(c);
  let repeatedHits = 0;
  let unpaidHits = 0;
  for (const hunt of hunts) {
    if (!hunt.signed) {
      attack.succeeded(`the published values of hunt ${hunt.huntId} fail the key holders' signature check`, hunt.detail);
      continue;
    }
    const hits = hunt.digs.map((d, index) => (d.square === hunt.treasure ? index : -1)).filter((index) => index >= 0);
    const first = hits[0];
    const expected = hunt.paid && first !== undefined ? table[first]! : 0n;
    const story =
      first === undefined
        ? "no dig hit"
        : `first hit on dig ${first + 1}${hits.length > 1 ? `, hit again on dig${hits.length > 2 ? "s" : ""} ${hits.slice(1).map((i) => i + 1).join(", ")}` : ""}`;
    attack.check(
      hunt.winnings === expected,
      `hunt ${hunt.huntId} (${hunt.paid ? "paid" : "unpaid"}, treasure ${squareName(hunt.treasure)}, ${hunt.digs.length} digs, ${story}): public winnings ${cusdt(hunt.winnings)} cUSDT, expected ${cusdt(expected)}`,
    );
    attack.check(hunt.winnings === 0n || table.includes(hunt.winnings), `hunt ${hunt.huntId}: the winnings are a prize-table value or zero`);
    if (hunt.paid && hits.length > 1) {
      repeatedHits++;
      const later = hits.slice(1).map((index) => cusdt(table[index]!));
      attack.refused(
        `hunt ${hunt.huntId}: a later hit replacing or adding to the first prize`,
        `it hit ${hits.length} times and was paid the prize for dig ${first! + 1} only, ${cusdt(hunt.winnings)} cUSDT (the later digs' prizes would have been ${later.join(", ")})`,
      );
    }
    if (!hunt.paid && hits.length > 0) {
      unpaidHits++;
      attack.refused(`hunt ${hunt.huntId}: an unpaid hunt earning a prize by hitting the treasure`, `it hit on dig ${first! + 1} and its winnings are ${cusdt(hunt.winnings)}`);
    }
  }
  attack.note(`${hunts.length} published hunts read; ${repeatedHits} of them hit more than once`);
  if (repeatedHits === 0) attack.untested("a second hit after the first", "no published hunt on this game has hit twice yet");
  // An unpaid hunt gets no clues, so nobody can aim at its treasure, and a hit by luck is 1 in 256 per dig.
  // What the chain does show, for the wallet's real digs: the encrypted switch that decides whether a dig
  // changes the winnings. Zama's executor logs every operation with the handles it took and gave, so the
  // switch can be traced back: it must be (hit AND the hunt's stored paid flag) AND NOT found.
  for (const kind of ["U6", "P5"] as const) {
    const entry = c.journal.hunts[kind];
    if (!entry) continue;
    const stored = await handlesOf(chain, BigInt(entry.huntId));
    let gated = 0;
    for (const dig of entry.digs) {
      const receipt = await chain.publicClient.getTransactionReceipt({ hash: dig.tx });
      if (winningsGate(receipt.logs, scope.hosts.executor, scope.game, stored.paid, table[dig.index]!)) gated++;
    }
    const published = hunts.find((h) => h.huntId.toString() === entry.huntId);
    const paidText = published ? (published.paid ? "true" : "false") : "not published";
    attack.check(
      gated === entry.digs.length,
      `hunt ${entry.huntId} (${kind}): in each of its ${entry.digs.length} dig(s) the winnings could change only if (hit AND the stored paid flag) AND NOT found, read from the executor's own log of the transaction`,
      `its paid flag, opened publicly, is ${paidText}`,
    );
    if (published && !published.paid && gated === entry.digs.length) {
      unpaidHits++;
      attack.refused(
        `hunt ${entry.huntId}: an unpaid hunt earning a prize, whatever square it digs`,
        `its proven paid flag is false and every dig's switch has that flag ANDed in, so a hit could not have set the winnings; they are ${cusdt(published.winnings)}`,
      );
    }
  }
  if (unpaidHits === 0) {
    attack.untested(
      "an unpaid hunt that hits the treasure",
      "none of the wallet's unpaid hunts with a dig is published yet, so its paid flag could not be opened; the rule is SoloHunt.sol:275",
    );
  }
  attack.note("what this does not cover: an unpaid dig that really lands on the treasure. That needs a known treasure, which only the mock chain's unit suite can arrange.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
