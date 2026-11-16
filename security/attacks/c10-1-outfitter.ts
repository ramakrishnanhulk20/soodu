// C10.1: the Outfitter holds no tokens after any call, reaches only the two token addresses fixed at
// deploy (and the game, for the bank), and gives a fixed amount per call.
// How it could fail: a call leaves mock USDT, cUSDT or an allowance behind in the Outfitter, pays a
// different amount, or touches some other address. Live: one outfit and one fundBank from the security
// wallet, then every balance, allowance and log emitter is read back.
import { type Address, type Hex, decodeEventLog, isAddressEqual, parseAbi } from "viem";
import { cusdtAbi, erc20Abi } from "./lib/chain.js";
import { balanceHandle, ensureOutfit, openBalances, openCampaign } from "./lib/campaign.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C10.1", "c10-1-outfitter", "the Outfitter keeps nothing, pays fixed amounts, and reaches only its two tokens and the game");
const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope } = chain;
  const outfitter = scope.outfitter;
  const read = <T>(address: Address, abi: Parameters<typeof chain.read>[1], name: string, args: readonly unknown[] = [], block?: bigint): Promise<T> =>
    chain.read<T>(address, abi, name, args, block);

  const [outfitAmount, bankAmount, oUsdt, oCusdt, oGame] = await Promise.all([
    read<bigint>(outfitter, chain.outfitterAbi, "OUTFIT_AMOUNT"),
    read<bigint>(outfitter, chain.outfitterAbi, "BANK_AMOUNT"),
    read<Address>(outfitter, chain.outfitterAbi, "usdt"),
    read<Address>(outfitter, chain.outfitterAbi, "cusdt"),
    read<Address>(outfitter, chain.outfitterAbi, "game"),
  ]);
  attack.check(
    isAddressEqual(oUsdt, scope.usdt) && isAddressEqual(oCusdt, scope.cusdt) && isAddressEqual(oGame, scope.game),
    "the Outfitter's three fixed addresses are the mock USDT, cUSDT and the game in the deployment record",
  );
  attack.check(outfitAmount === 100_000_000n && bankAmount === 100_000_000_000n, "the amounts are constants: 100 cUSDT per outfit, 100,000 cUSDT per fundBank", `${outfitAmount}, ${bankAmount}`);

  const holdings = async (block?: bigint) => ({
    usdt: await read<bigint>(scope.usdt, erc20Abi, "balanceOf", [outfitter], block),
    cusdtHandle: await read<Hex>(scope.cusdt, cusdtAbi, "confidentialBalanceOf", [outfitter], block),
    toToken: await read<bigint>(scope.usdt, erc20Abi, "allowance", [outfitter, scope.cusdt], block),
    toGame: await read<bigint>(scope.usdt, erc20Abi, "allowance", [outfitter, scope.game], block),
  });
  const allowedEmitters = [scope.usdt, scope.cusdt, scope.game, outfitter, ...Object.values(scope.hosts)];
  const emittersOk = (logs: readonly { address: Address }[]): string[] =>
    [...new Set(logs.map((l) => l.address.toLowerCase()))].filter((a) => !allowedEmitters.some((allowed) => isAddressEqual(allowed, a as Address)));
  const usdtMoves = (logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]) =>
    logs
      .filter((l) => isAddressEqual(l.address, scope.usdt))
      .flatMap((l) => {
        try {
          const d = decodeEventLog({ abi: transferAbi, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
          return [d.args as { from: Address; to: Address; value: bigint }];
        } catch {
          return [];
        }
      });

  const before = await holdings();
  const walletBefore = await balanceHandle(c);
  const alreadyOutfitted = c.journal.outfit !== undefined;
  const outfit = await ensureOutfit(c);
  const outfitReceipt = await chain.publicClient.getTransactionReceipt({ hash: outfit.tx });
  const afterOutfit = await holdings();
  attack.check(
    afterOutfit.usdt === before.usdt && afterOutfit.cusdtHandle === before.cusdtHandle && afterOutfit.toToken === 0n && afterOutfit.toGame === 0n,
    "after outfit the Outfitter holds what it held before: no mock USDT gained, no cUSDT balance, no allowance left to cUSDT or the game",
    `mock USDT ${afterOutfit.usdt}, cUSDT handle ${afterOutfit.cusdtHandle}, allowances ${afterOutfit.toToken} and ${afterOutfit.toGame}; ${attack.tx("outfit", outfit.tx)}`,
  );
  const outfitMoves = usdtMoves(outfitReceipt.logs);
  const minted = outfitMoves.filter((m) => BigInt(m.from) === 0n && isAddressEqual(m.to, outfitter));
  const wrapped = outfitMoves.filter((m) => isAddressEqual(m.from, outfitter) && isAddressEqual(m.to, scope.cusdt));
  attack.check(
    outfitMoves.length === 2 && minted.length === 1 && wrapped.length === 1 && minted[0]!.value === outfitAmount && wrapped[0]!.value === outfitAmount,
    "outfit moved mock USDT exactly twice: 100 minted to the Outfitter, the same 100 pulled by cUSDT",
    `${outfitMoves.length} mock USDT transfers in the receipt`,
  );
  attack.check(emittersOk(outfitReceipt.logs).length === 0, "every log of the outfit came from the mock USDT, cUSDT, the Outfitter or a Zama host contract", `strangers: [${emittersOk(outfitReceipt.logs).join(",")}]`);
  const toWallet = chain.events(outfitReceipt, scope.cusdt, cusdtAbi, "ConfidentialTransfer").filter((e) => isAddressEqual(e.to as Address, chain.wallet.address));
  attack.check(toWallet.length === 1 && BigInt(toWallet[0]!.from as Address) === 0n, "outfit minted cUSDT to the caller and to nobody else", `${toWallet.length} confidential mint to the wallet`);
  if (!alreadyOutfitted) {
    const [was, now] = await openBalances(c, [walletBefore, await balanceHandle(c, BigInt(outfit.block))]);
    attack.check(now! - was! === outfitAmount, "the wallet's decrypted cUSDT balance rose by exactly 100 (opened by the wallet through the SDK)", `${was} to ${now}`);
  } else {
    attack.note("the outfit was sent in an earlier run; the balance rise was checked then (see the saved log of that run)");
  }

  // One real top-up of the bank by a wallet that is not the owner: the same call C5.3 leans on.
  const depositsBefore = await read<bigint>(scope.game, chain.gameAbi, "depositsTotal");
  const capacityBefore = await read<bigint>(scope.game, chain.gameAbi, "capacityLeft");
  if (!c.journal.fundBank) {
    const mined = await chain.send("fundBank", { address: outfitter, abi: chain.outfitterAbi, functionName: "fundBank" });
    c.journal.fundBank = {
      tx: mined.receipt.transactionHash,
      block: mined.receipt.blockNumber.toString(),
      gasUsed: mined.receipt.gasUsed.toString(),
      gasLimit: mined.gasLimit.toString(),
      calldataBytes: 4,
    };
    c.save();
    await chain.headAtLeast(mined.receipt.blockNumber + 1n);
    const block = mined.receipt.blockNumber;
    const [depositsAfter, capacityAfter] = await Promise.all([
      read<bigint>(scope.game, chain.gameAbi, "depositsTotal", [], block),
      read<bigint>(scope.game, chain.gameAbi, "capacityLeft", [], block),
    ]);
    const depositsPrior = await read<bigint>(scope.game, chain.gameAbi, "depositsTotal", [], block - 1n).catch(() => depositsBefore);
    attack.check(depositsAfter - depositsPrior === bankAmount, "fundBank raised depositsTotal by exactly 100,000 cUSDT", `${depositsPrior} to ${depositsAfter}; capacityLeft ${capacityBefore} to ${capacityAfter}`);
  } else {
    attack.note("fundBank was sent in an earlier run; its receipt is checked again below");
  }
  const fund = c.journal.fundBank!;
  const fundReceipt = await chain.publicClient.getTransactionReceipt({ hash: fund.tx });
  const afterFund = await holdings();
  attack.check(
    afterFund.usdt === before.usdt && afterFund.cusdtHandle === before.cusdtHandle && afterFund.toToken === 0n && afterFund.toGame === 0n,
    "after fundBank the Outfitter again holds nothing new and has no allowance left",
    `mock USDT ${afterFund.usdt}, allowances ${afterFund.toToken} and ${afterFund.toGame}; ${attack.tx("fundBank", fund.tx)}`,
  );
  const fundMoves = usdtMoves(fundReceipt.logs);
  attack.check(
    fundMoves.length === 3 &&
      fundMoves.every((m) => m.value === bankAmount) &&
      fundMoves.some((m) => BigInt(m.from) === 0n && isAddressEqual(m.to, outfitter)) &&
      fundMoves.some((m) => isAddressEqual(m.from, outfitter) && isAddressEqual(m.to, scope.game)) &&
      fundMoves.some((m) => isAddressEqual(m.from, scope.game) && isAddressEqual(m.to, scope.cusdt)),
    "fundBank moved mock USDT exactly three times, 100,000 each: minted to the Outfitter, pulled by the game, pulled by cUSDT",
    `${fundMoves.length} mock USDT transfers in the receipt`,
  );
  const funded = chain.events(fundReceipt, scope.game, chain.gameAbi, "Funded");
  attack.check(funded.length === 1 && funded[0]!.amount === bankAmount && isAddressEqual(funded[0]!.funder as Address, outfitter), "the game logged one Funded event for exactly 100,000 cUSDT from the Outfitter");
  const bankMint = chain.events(fundReceipt, scope.cusdt, cusdtAbi, "ConfidentialTransfer");
  attack.check(bankMint.length === 1 && isAddressEqual(bankMint[0]!.to as Address, scope.game) && BigInt(bankMint[0]!.from as Address) === 0n, "the only cUSDT minted by fundBank went to the game");
  attack.check(emittersOk(fundReceipt.logs).length === 0, "every log of the fundBank came from the tokens, the game, the Outfitter or a Zama host contract", `strangers: [${emittersOk(fundReceipt.logs).join(",")}]`);

  // Neither function takes an argument, so a caller has nothing to redirect. A stranger's calls behave the same.
  const stranger = chain.throwaway().account.address;
  const asStranger = await chain.call(stranger, { address: outfitter, abi: chain.outfitterAbi, functionName: "outfit" });
  attack.check(!asStranger.reverted, "outfit is open to anyone: a fresh address's call would succeed (eth_call, nothing sent)", stranger);
  attack.note("not covered here: a donation. Anyone can send mock USDT or cUSDT straight to the Outfitter, and it would sit there for good (no rescue). That breaks no call and moves nobody's money.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
