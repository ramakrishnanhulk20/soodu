// C3.2: the deposit total rises only inside fund, only by the cUSDT the game itself received from
// wrapping mock USDT pulled from the caller. The constructor checked that cUSDT's underlying is the given
// mock USDT, that both have 6 decimals and that the wrap rate is 1. Deposits per call are capped.
// How it could fail: the counter going up without cUSDT arriving (a deposit of the wrong token, a failed
// pull that still counts, a rate other than 1), which would let hunts start that the bank cannot pay.
// Live reads and eth_calls. Sends nothing.
import { type Address } from "viem";
import { cusdtAbi, erc20Abi, openChain } from "./lib/chain.js";
import { bankHistory } from "./lib/bank.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.2", "c3-2-deposits", "the deposit counter rises only by cUSDT the game really received");

async function main(): Promise<void> {
  const chain = await openChain();
  const { scope, gameAbi } = chain;
  const stranger = chain.throwaway().account.address;
  const game = (functionName: string, args: readonly unknown[] = []) => ({ address: scope.game, abi: gameAbi, functionName, args });

  // The facts the constructor checked, read again today (cUSDT is upgradeable, so they could have moved).
  const [underlying, tokenDecimals, rate, usdtDecimals, cap, maxSupply, supply] = await Promise.all([
    chain.read<Address>(scope.cusdt, cusdtAbi, "underlying"),
    chain.read<number>(scope.cusdt, cusdtAbi, "decimals"),
    chain.read<bigint>(scope.cusdt, cusdtAbi, "rate"),
    chain.read<number>(scope.usdt, erc20Abi, "decimals"),
    chain.read<bigint>(scope.game, gameAbi, "MAX_FUND_PER_CALL"),
    chain.read<bigint>(scope.cusdt, cusdtAbi, "maxTotalSupply"),
    chain.read<bigint>(scope.cusdt, cusdtAbi, "inferredTotalSupply"),
  ]);
  attack.check(underlying.toLowerCase() === scope.usdt.toLowerCase(), "cUSDT's underlying token is the mock USDT the game pulls deposits in");
  attack.check(tokenDecimals === 6 && usdtDecimals === 6 && rate === 1n, "both tokens have 6 decimals and one mock USDT unit wraps into one cUSDT unit", `decimals ${tokenDecimals} and ${usdtDecimals}, rate ${rate}`);
  attack.check(cap === 100_000_000_000n && cap < 2n ** 64n, "one fund call is capped at 100,000 cUSDT, far below the token's 64-bit ceiling", `cap ${cap}, ceiling ${maxSupply}, cUSDT wrapped so far ${supply}`);

  // Every time the counter has ever moved.
  const history = await bankHistory(chain);
  const depositsTotal = await chain.read<bigint>(scope.game, gameAbi, "depositsTotal");
  const sum = history.deposits.reduce((total, d) => total + d.amount, 0n);
  attack.check(sum === depositsTotal, `depositsTotal equals the sum of the ${history.deposits.length} Funded events, so nothing but fund has ever raised it`, `${depositsTotal}`);
  const exact = history.deposits.filter((d) => d.wrapped === d.amount && d.minted === d.amount && d.mints === 1 && d.amount <= cap);
  attack.check(
    exact.length === history.deposits.length,
    `in each of those ${history.deposits.length} transactions cUSDT pulled exactly the counted amount of mock USDT from the game and minted exactly that to the game, once`,
  );
  const funders = [...new Set(history.deposits.map((d) => d.funder.toLowerCase()))];
  attack.note(`funders so far: ${funders.join(", ")} (the Outfitter is ${scope.outfitter.toLowerCase()})`);

  // Raising the counter without paying.
  attack.expectRevert("fund with amount zero", await chain.call(stranger, game("fund", [0n])), ["BadAmount"]);
  attack.expectRevert("fund with one unit over the cap", await chain.call(stranger, game("fund", [cap + 1n])), ["BadAmount"]);
  attack.expectRevert("fund with the largest possible number", await chain.call(stranger, game("fund", [2n ** 256n - 1n])), ["BadAmount"]);
  attack.expectRevert("fund by an account that approved nothing and holds nothing", await chain.call(stranger, game("fund", [1n])), ["ERC20InsufficientAllowance", "ERC20InsufficientBalance", "SafeERC20FailedOperation"]);
  attack.expectRevert("fund at the cap by an account that approved nothing", await chain.call(stranger, game("fund", [cap])), ["ERC20InsufficientAllowance", "ERC20InsufficientBalance", "SafeERC20FailedOperation"]);
  attack.expectRevert("fund by the Outfitter's address outside a fundBank call", await chain.call(scope.outfitter, game("fund", [1n])), ["ERC20InsufficientAllowance", "ERC20InsufficientBalance", "SafeERC20FailedOperation"]);
  attack.expectRevert("fund by the owner with no mock USDT approved", await chain.call(scope.deployer, game("fund", [1n])), ["ERC20InsufficientAllowance", "ERC20InsufficientBalance", "SafeERC20FailedOperation"]);

  // Nothing else writes the counter: no other function in the ABI could, and a direct gift of cUSDT is not counted.
  const leftover = await chain.read<bigint>(scope.usdt, erc20Abi, "allowance", [scope.game, scope.cusdt]);
  const stray = await chain.read<bigint>(scope.usdt, erc20Abi, "balanceOf", [scope.game]);
  attack.check(leftover === 0n, "the game has no mock USDT allowance left open to cUSDT between deposits", `${leftover}`);
  attack.note(`mock USDT sitting in the game right now: ${stray} (anything here was sent by mistake and is not counted as cover)`);
  attack.note("a reverted deposit leaves the counter where it was: the counter is raised first and the whole call reverts with the pull or the wrap. The fork test C3_8 shows the counter moves by exactly the deposit even when the token misbehaves during the wrap, and C5_3 shows a gift of cUSDT sent straight to the game changes no capacity.");
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
