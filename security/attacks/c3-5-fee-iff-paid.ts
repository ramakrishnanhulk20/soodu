// C3.5: the token keeps the fee if and only if the hunt is marked paid, and the game spends nothing
// inside the callback.
// How it could fail: a start that is marked paid while its fee is refunded (free clues), or a start that
// is not paid while the token keeps the money. Live: the security wallet starts five hunts, sending
// nothing, 4 cUSDT, its whole balance, 6 cUSDT and exactly 5 cUSDT, and opens its own balance before and
// after each start and each finish.
import { type Address, type Hex, isAddressEqual } from "viem";
import { cusdtAbi } from "./lib/chain.js";
import { type HuntEntry, ensureHunt, openBalances, openCampaign } from "./lib/campaign.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.5", "c3-5-fee-iff-paid", "the fee is kept if and only if the hunt is paid");
const FEE = 5_000_000n;
const cusdt = (units: bigint): string => (Number(units) / 1e6).toString();

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const unpaid: HuntEntry[] = [];
  unpaid.push(await ensureHunt(c, "U0", { finished: true }));
  unpaid.push(await ensureHunt(c, "U4", { finished: true }));
  unpaid.push(await ensureHunt(c, "UW", { finished: true }));
  unpaid.push(await ensureHunt(c, "U6", { digs: 1, finished: true }));
  const paid = await ensureHunt(c, "P5");

  const handles: Hex[] = [];
  for (const h of [...unpaid, paid]) handles.push(h.balanceHandles.before, h.balanceHandles.afterStart, h.balanceHandles.afterFinish ?? h.balanceHandles.afterStart);
  const opened = await openBalances(c, handles);
  const balances = (index: number) => ({ before: opened[3 * index]!, afterStart: opened[3 * index + 1]!, afterFinish: opened[3 * index + 2]! });

  for (const [index, h] of unpaid.entries()) {
    const b = balances(index);
    const evidence = `hunt ${h.huntId}, sent ${h.fee}: balance ${cusdt(b.before)} before, ${cusdt(b.afterStart)} after the start; ${attack.tx("start", h.start.tx)}`;
    if (b.afterStart === b.before) attack.refused(`keeping the fee of a start that sent ${h.fee}`, "the token refunded all of it, so an unpaid hunt costs the player nothing and earns the bank nothing", evidence);
    else attack.succeeded(`a start that sent ${h.fee} changed the wallet's balance by ${cusdt(b.afterStart - b.before)}`, evidence);
    if (h.finish) {
      attack.check(b.afterFinish === b.afterStart && !h.finish.deferred, `hunt ${h.huntId} (unpaid, ${h.digs.length} digs) finished and paid exactly zero`, `balance ${cusdt(b.afterFinish)} after the finish; ${attack.tx("finish", h.finish.tx)}`);
    }
  }
  const u6 = unpaid[3]!;
  attack.check(u6.digs[0]?.clue === 7, "the 6 cUSDT hunt was treated as unpaid by the game too: its dig opened to the constant clue 7", `hunt ${u6.huntId}, ${attack.tx("dig", u6.digs[0]!.tx)}`);

  const p = balances(unpaid.length);
  const evidence = `hunt ${paid.huntId}: balance ${cusdt(p.before)} before, ${cusdt(p.afterStart)} after the start; ${attack.tx("start", paid.start.tx)}`;
  attack.check(p.before - p.afterStart === FEE, "the start that sent exactly 5 cUSDT cost the wallet exactly 5 cUSDT", evidence);

  // The same two token transfers happen in every start, paid or not: the fee in, the refund (maybe zero) back.
  for (const h of [...unpaid, paid]) {
    const receipt = await chain.publicClient.getTransactionReceipt({ hash: h.start.tx });
    const moves = chain.events(receipt, chain.scope.cusdt, cusdtAbi, "ConfidentialTransfer");
    const shape =
      moves.length === 2 &&
      isAddressEqual(moves[0]!.from as Address, chain.wallet.address) && isAddressEqual(moves[0]!.to as Address, chain.scope.game) &&
      isAddressEqual(moves[1]!.from as Address, chain.scope.game) && isAddressEqual(moves[1]!.to as Address, chain.wallet.address);
    attack.check(shape, `hunt ${h.huntId} (${h.fee}): the start made exactly two token moves, wallet to game then game to wallet, and the game itself sent nothing`, `${moves.length} ConfidentialTransfer events`);
  }
  attack.note("what this does not cover: a start by an account whose balance is smaller than the amount it sends (the token then moves zero); the unit suite covers it on the mock token.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
