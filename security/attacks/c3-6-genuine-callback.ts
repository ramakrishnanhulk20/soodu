// C3.6: a hunt starts only inside a genuine cUSDT callback: the caller is the cUSDT address fixed at
// deploy, operator equals from, from is neither zero nor the game, data is empty, starting is not paused,
// the player has no live hunt, and capacity allows it.
// How it could fail: anything but cUSDT calling the callback could invent a paid hunt; an approved
// operator could start hunts with someone else's money; a second live hunt could be opened.
// Live eth_calls from the security wallet, a stranger, the owner and the Outfitter's address. The paths
// that need a second party inside cUSDT (an operator, the token's own address) run on a local fork.
import { type Address, type Hex, toHex } from "viem";
import { cusdtAbi } from "./lib/chain.js";
import { liveHuntWithDigs, openCampaign } from "./lib/campaign.js";
import { runFork } from "./lib/fork.js";
import { Attack } from "./lib/report.js";

const attack = new Attack("C3.6", "c3-6-genuine-callback", "a hunt starts only inside a genuine cUSDT callback");

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, gameAbi, wallet } = chain;
  const stranger = chain.throwaway().account.address;
  const zero = toHex(0, { size: 32 });
  const someHandle = c.journal.hunts.P5?.balanceHandles.afterStart ?? toHex(1, { size: 32 });
  const before = await chain.read<bigint>(scope.game, gameAbi, "huntCount");

  const hook = (from: Address, operator: Address, player: Address, data: Hex) =>
    chain.call(from, { address: scope.game, abi: gameAbi, functionName: "onConfidentialTransferReceived", args: [operator, player, someHandle, data] });
  const callers: [string, Address][] = [
    ["the security wallet", wallet.address],
    ["a stranger", stranger],
    ["the owner", scope.deployer],
    ["the Outfitter's address", scope.outfitter],
    ["the mock USDT's address", scope.usdt],
  ];
  for (const [who, from] of callers) {
    attack.expectRevert(`the callback called directly by ${who}, naming itself as a player who paid`, await hook(from, from, from, "0x"), ["NotToken"]);
  }
  attack.expectRevert("the callback called directly by a stranger, naming the security wallet as the player", await hook(stranger, wallet.address, wallet.address, "0x"), ["NotToken"]);

  const start = (from: Address, data: Hex) =>
    chain.call(from, { address: scope.cusdt, abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [scope.game, zero, "0x", data] });
  // The data check comes before the live-hunt check, so the caller's own hunts do not matter here.
  attack.expectRevert("a start through cUSDT with one byte of data attached", await start(wallet.address, "0x00"), ["DataNotEmpty"]);
  attack.expectRevert("a start through cUSDT with 32 bytes of data attached", await start(stranger, toHex(7, { size: 32 })), ["DataNotEmpty"]);

  const live = await liveHuntWithDigs(c);
  attack.expectRevert(`a second start while the wallet's hunt ${live.huntId} is live`, await start(wallet.address, "0x"), ["HuntAlreadyLive"]);

  // An operator the holder never approved: the token itself refuses before the game is asked.
  const asOperator = await chain.call(stranger, {
    address: scope.cusdt,
    abi: cusdtAbi,
    functionName: "confidentialTransferFromAndCall",
    args: [wallet.address, scope.game, zero, "0x", "0x"],
  });
  attack.expectRevert("a stranger moving the wallet's cUSDT into a start without being its operator", asOperator, ["ERC7984UnauthorizedSpender"]);
  const after = await chain.read<bigint>(scope.game, gameAbi, "huntCount");
  attack.note(`huntCount ${before} before these calls and ${after} after: none of them was sent, and it moves only with real starts`);

  console.log("");
  await runFork(
    attack,
    c,
    "C3_6_Callback",
    {
      test_C3_6_anOperatorCannotStartAHuntWithAHoldersMoney: "an operator the holder DID approve starting a hunt with the holder's cUSDT",
      test_C3_6_callbackRefusesEveryForgedShape:
        "the callback called by a stranger, the owner and the Outfitter; and, from the token's own address, with an operator, a zero player, the game as player, and data; then data and a second live hunt through the real token",
    },
    { isolate: true },
  );
  attack.note("paused starts and a full bank are in C3.7's and C5.3's fork tests.");
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
