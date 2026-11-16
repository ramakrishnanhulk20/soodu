// C3.1: at every moment the bank's real cUSDT balance is at least the largest prize times the number of
// hunts not yet paid out. The rule that enforces it: a hunt may start only while (hunts ever started + 1)
// times 100 cUSDT is at most the total ever deposited.
// How it could fail: the public deposit counter runs ahead of the cUSDT the game really received, so an
// honest winner is silently paid zero. Nobody can open the bank's balance on the live chain, by design, so
// this rebuilds the bank from public facts: every deposit's receipt shows the mock USDT cUSDT pulled and
// the clear amount cUSDT encrypted for the mint, and every start is checked against the deposits made
// before it. Sends nothing.
import { aclAbi, cusdtAbi, openChain } from "./lib/chain.js";
import { bankHistory } from "./lib/bank.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.1", "c3-1-solvency", "the bank always covers the largest prize for every hunt not yet paid");
const cusdt = (units: bigint): string => (Number(units) / 1e6).toLocaleString("en-US");

async function main(): Promise<void> {
  const chain = await openChain();
  const { scope, gameAbi } = chain;
  const [maxPrize, depositsTotal, huntCount] = await Promise.all([
    chain.read<bigint>(scope.game, gameAbi, "MAX_PRIZE"),
    chain.read<bigint>(scope.game, gameAbi, "depositsTotal"),
    chain.read<bigint>(scope.game, gameAbi, "huntCount"),
  ]);
  const history = await bankHistory(chain);
  const deposited = history.deposits.reduce((sum, d) => sum + d.amount, 0n);
  const really = history.deposits.reduce((sum, d) => sum + d.minted, 0n);
  attack.check(deposited === depositsTotal, `the game's depositsTotal (${cusdt(depositsTotal)} cUSDT) equals the sum of its ${history.deposits.length} Funded events`);
  attack.check(
    really === depositsTotal && history.deposits.every((d) => d.minted === d.amount && d.wrapped === d.amount && d.mints === 1),
    `every one of the ${history.deposits.length} deposits really arrived: cUSDT pulled exactly the deposit in mock USDT from the game and encrypted exactly that amount for one mint to the game`,
    `${cusdt(really)} cUSDT minted to the bank in all, read from Zama's executor logs`,
  );
  attack.check(BigInt(history.starts.length) === huntCount, `huntCount (${huntCount}) equals the number of HuntStarted events`);

  // The rule, replayed at every start in chain order.
  const timeline = [
    ...history.deposits.map((d) => ({ block: d.block, logIndex: d.logIndex, deposit: d.amount, start: false })),
    ...history.starts.map((s) => ({ block: s.block, logIndex: s.logIndex, deposit: 0n, start: true })),
  ].sort((a, b) => (a.block === b.block ? a.logIndex - b.logIndex : Number(a.block - b.block)));
  let cover = 0n;
  let hunts = 0n;
  let tightest = cover;
  let broken = 0;
  for (const step of timeline) {
    cover += step.deposit;
    if (!step.start) continue;
    hunts++;
    if (hunts * maxPrize > cover) broken++;
    tightest = cover - hunts * maxPrize;
  }
  attack.check(broken === 0, `at each of the ${hunts} starts, (hunts started so far) x ${cusdt(maxPrize)} cUSDT was at most the deposits made before it`, `spare cover after the latest start: ${cusdt(tightest)} cUSDT`);

  // What that gives for the real balance: deposits in full, fees kept on top, and at most one largest prize out per finished hunt.
  const worstCaseBalance = really - BigInt(history.finished) * maxPrize;
  const stillOwed = (huntCount - BigInt(history.finished)) * maxPrize;
  attack.check(
    worstCaseBalance >= stillOwed,
    `even if every one of the ${history.finished} finished hunts had been paid the largest prize, the bank would hold ${cusdt(worstCaseBalance)} cUSDT against ${cusdt(stillOwed)} for the ${huntCount - BigInt(history.finished)} hunts not yet finished`,
    "a payout is at most the largest prize: C3.3's script shows it on the wallet's own balance",
  );

  // Trying to see or move the bank's balance directly.
  const bank = await chain.read<`0x${string}`>(scope.cusdt, cusdtAbi, "confidentialBalanceOf", [scope.game]);
  const stranger = chain.throwaway().account.address;
  const peeks = await Promise.all(
    [stranger, scope.deployer, chain.wallet.address, scope.outfitter].map((account) => chain.read<boolean>(scope.hosts.acl, aclAbi, "persistAllowed", [bank, account])),
  );
  const publicNow = await chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [bank]);
  if (peeks.some(Boolean) || publicNow) attack.succeeded("someone other than the game and cUSDT can open the bank's balance", bank);
  else attack.refused("a stranger, the owner, a player or the Outfitter opening the bank's balance", "Zama's access list allows none of them on it, and it is not public", bank);
  attack.untested(
    "the bank's real balance, opened",
    "only the game and cUSDT may use that handle, so nobody can decrypt it on the live chain. The stateful fuzz test in packages/contracts-forge decrypts it on the mock after every step",
  );
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
