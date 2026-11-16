// C1.1: until a hunt is finished and the reveal delay has passed, no address but the game can open,
// privately or publicly, the treasure or any value computed from it. The exceptions are the clue, for the
// hunt's player, and at finish the amount cUSDT paid the player.
// How it could fail: one grant too many. Live, on the security wallet's own hunt with at least one dig:
//  1. every lasting grant the start and each dig made is read from Zama's access list events and must be
//     on the short list of grants the design allows;
//  2. every handle the game computed in those transactions (not only the stored ones) is asked about on
//     the access list, for a stranger, the owner, the Outfitter, cUSDT and the player;
//  3. a stranger and the player try to open the secrets through the SDK, privately and publicly.
import { type Address, type Hex, type TransactionReceipt, isAddressEqual, toEventSelector } from "viem";
import { type Chain, aclAbi } from "./lib/chain.js";
import { liveHuntWithDigs, openCampaign } from "./lib/campaign.js";
import { foundHandle, grantsIn, handleType, handlesOf, huntOf } from "./lib/hunt.js";
import { Attack } from "./lib/report.js";
import { isAclPublicRefusal, isAclUserRefusal, makeSdk, openPrivately, refusalText, tryOpenPrivately, tryOpenPublicly } from "./lib/zama.js";

const attack = new Attack("C1.1", "c1-1-sealed", "nobody but the game can open the treasure or anything computed from it");

const TRIVIAL_ENCRYPT = toEventSelector("TrivialEncrypt(address,uint256,uint8,bytes32)");

/** Handles the game itself asked Zama's executor to compute in a transaction, and which of them are plain constants. */
function computedByGame(chain: Chain, receipt: TransactionReceipt): { computed: Hex[]; constants: Set<Hex> } {
  const computed = new Set<Hex>();
  const constants = new Set<Hex>();
  for (const log of receipt.logs) {
    if (!isAddressEqual(log.address, chain.scope.hosts.executor)) continue;
    const caller = `0x${(log.topics[1] ?? "").slice(-40)}` as Address;
    const result = `0x${log.data.slice(-64)}`.toLowerCase() as Hex;
    const words = (log.data.length - 2) / 64;
    // VerifyInput carries the proof bytes after its result; its result is the fifth word.
    const handle = words > 6 ? (`0x${log.data.slice(2 + 4 * 64, 2 + 5 * 64)}`.toLowerCase() as Hex) : result;
    if (log.topics[0]?.toLowerCase() === TRIVIAL_ENCRYPT.toLowerCase()) constants.add(handle);
    if (isAddressEqual(caller, chain.scope.game)) computed.add(handle);
  }
  return { computed: [...computed], constants };
}

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain } = c;
  const { scope, wallet } = chain;
  const entry = await liveHuntWithDigs(c);
  const huntId = BigInt(entry.huntId);
  const state = await huntOf(chain, huntId);
  attack.note(`target: the wallet's own hunt ${huntId} (${entry.kind}, sent ${entry.fee}), stage ${state.stage}, ${state.digs} digs`);
  const handles = await handlesOf(chain, huntId);
  const { found, layoutMatches } = await foundHandle(chain, huntId, handles);
  attack.check(layoutMatches, "the found flag's handle was read from storage beside the treasure, paid and winnings handles the view reports");
  const clues = entry.digs.map((d) => d.clueHandle.toLowerCase() as Hex);
  const squares = handles.squares.slice(0, state.digs).map((h) => h.toLowerCase() as Hex);
  const secrets: [string, Hex][] = [
    ["treasure", handles.treasure.toLowerCase() as Hex],
    ["paid flag", handles.paid.toLowerCase() as Hex],
    ["found flag", found],
    ["winnings", handles.winnings.toLowerCase() as Hex],
  ];
  const secretSet = new Set(secrets.map(([, h]) => h));

  // 1. The lasting grants, from the access list's own events.
  const receipts: [string, TransactionReceipt][] = [["start", await chain.publicClient.getTransactionReceipt({ hash: entry.start.tx })]];
  for (const d of entry.digs) receipts.push([`dig ${d.index + 1}`, await chain.publicClient.getTransactionReceipt({ hash: d.tx })]);
  const tokenGrantsToPlayer = new Set<Hex>();
  const constants = new Set<Hex>();
  const computed = new Set<Hex>();
  for (const [step, receipt] of receipts) {
    const { grants, madePublic } = grantsIn(chain, receipt);
    const byGame = grants.filter((g) => isAddressEqual(g.caller, scope.game));
    const gameToOthers = byGame.filter((g) => !isAddressEqual(g.account, scope.game));
    const expectedToPlayer = step === "start" ? [] : clues.filter((clue) => byGame.some((g) => g.handle === clue));
    const onlyClue = gameToOthers.every((g) => isAddressEqual(g.account, wallet.address) && clues.includes(g.handle)) && gameToOthers.length === expectedToPlayer.length;
    attack.check(
      onlyClue,
      `${step}: of the ${byGame.length} lasting grants the game made, ${byGame.length - gameToOthers.length} are to itself and ${gameToOthers.length} to anyone else${step === "start" ? "" : " (the dig's clue, to the player)"}`,
      `tx ${receipt.transactionHash}`,
    );
    const outsiders = grants.filter((g) => ![scope.game, scope.cusdt, wallet.address].some((a) => isAddressEqual(a, g.account)));
    attack.check(outsiders.length === 0, `${step}: no lasting grant of any handle to any address other than the game, cUSDT and the player`, `${grants.length} grants in the receipt`);
    const secretLeaks = grants.filter((g) => (secretSet.has(g.handle) || squares.includes(g.handle)) && !isAddressEqual(g.account, scope.game));
    attack.check(secretLeaks.length === 0, `${step}: the treasure, paid flag, found flag, winnings and dug squares were granted to nobody but the game`);
    attack.check(madePublic.length === 0, `${step}: nothing was made publicly decryptable`);
    for (const g of grants) if (isAddressEqual(g.caller, scope.cusdt) && isAddressEqual(g.account, wallet.address)) tokenGrantsToPlayer.add(g.handle);
    const own = computedByGame(chain, receipt);
    for (const h of own.computed) computed.add(h);
    for (const h of own.constants) constants.add(h);
  }

  // 2. Every handle the game computed, asked about on the access list right now.
  const stranger = chain.throwaway();
  const everyone: [string, Address][] = [
    ["a stranger", stranger.account.address],
    ["the owner", scope.deployer],
    ["the Outfitter", scope.outfitter],
    ["cUSDT", scope.cusdt],
    ["the player", wallet.address],
  ];
  for (const [, h] of secrets) computed.add(h);
  const toAsk = [...computed].filter((h) => !constants.has(h));
  let asked = 0;
  const leaks: string[] = [];
  for (const handle of toAsk) {
    const isClue = clues.includes(handle);
    const answers = await Promise.all([
      ...everyone.map(([, account]) => chain.read<boolean>(scope.hosts.acl, aclAbi, "persistAllowed", [handle, account])),
      chain.read<boolean>(scope.hosts.acl, aclAbi, "isAllowedForDecryption", [handle]),
    ]);
    asked += answers.length;
    everyone.forEach(([who, account], i) => {
      const byDesign = isClue && isAddressEqual(account, wallet.address);
      if (answers[i] && !byDesign) leaks.push(`${who} may use ${handle} (${handleType(handle)})`);
      if (!answers[i] && byDesign) leaks.push(`the player may NOT use its own clue ${handle}`);
    });
    if (answers[everyone.length]) leaks.push(`${handle} is publicly decryptable`);
  }
  attack.check(
    leaks.length === 0,
    `all ${toAsk.length} values the game computed in the start and the ${entry.digs.length} dig(s) (stored ones and every step in between) are usable by nobody: not a stranger, the owner, the Outfitter or cUSDT, and by the player only for its ${clues.length} clue(s); none is public`,
    `${asked} access list reads${leaks.length ? `; ${leaks.slice(0, 5).join("; ")}` : ""}`,
  );
  attack.note(`${constants.size} plain constants (encryptions of 0, false, 7, 5 and prizes) were left out: they are public numbers, not secrets (threat model C9.4)`);

  // 3. Opens through the SDK. First a control: the player opens its own clue, so a refusal below is real.
  const [control] = await openPrivately(c.sdk, "control", [clues[clues.length - 1]!], scope.game);
  attack.check(Number(control) === entry.digs[entry.digs.length - 1]!.clue, `control: the player opened its own latest clue through the SDK (${control}), so the relayer path works right now`);
  const strangerSdk = makeSdk(chain.publicClient, stranger.walletClient);
  try {
    const privately: [string, Hex][] = [...secrets, ["dug square 1", squares[0]!]];
    for (const [who, sdk, targets] of [
      ["a stranger", strangerSdk, [...privately, ["clue 1", clues[0]!] as [string, Hex]]],
      ["the player", c.sdk, privately],
    ] as const) {
      for (const [name, handle] of targets) {
        const attempt = await tryOpenPrivately(sdk, handle, scope.game);
        if (attempt.opened) attack.succeeded(`${who} opened the live hunt's ${name}: ${attempt.value}`, handle);
        else if (isAclUserRefusal(attempt.error)) attack.refused(`${who} user-decrypts the live hunt's ${name}`, refusalText(attempt.error).slice(0, 140), "refused from Zama's access list, read on chain by the SDK");
        else attack.succeeded(`${who}'s open of the ${name} failed, but not because of the access list: ${refusalText(attempt.error)}`, handle);
      }
    }
    for (const [name, handle] of [...secrets, ["clue 1", clues[0]!] as [string, Hex], ["dug square 1", squares[0]!] as [string, Hex]]) {
      const attempt = await tryOpenPublicly(strangerSdk, handle);
      if (attempt.opened) attack.succeeded(`anyone can public-decrypt the live hunt's ${name}: ${attempt.value}`, handle);
      else if (isAclPublicRefusal(attempt.error)) attack.refused(`anyone public-decrypts the live hunt's ${name}`, refusalText(attempt.error).slice(0, 140), "refused from Zama's access list, read on chain by the SDK");
      else attack.succeeded(`the public open of the ${name} failed, but not because of the access list: ${refusalText(attempt.error)}`, handle);
    }
  } finally {
    strangerSdk.terminate();
  }
  attack.note(`by design and not secrets of the hunt: cUSDT granted the player ${tokenGrantsToPlayer.size} token handles (its own balance and the amounts it sent or got back)`);
  attack.untested(
    "raw requests to Zama's relayer that skip the SDK's access-list check",
    "this audit's scope keeps Zama's services out. The SDK refuses from the same on-chain access list the relayer and key holders read, and that list is what section 2 read directly. Whether Zama's network enforces its own list is Zama's protocol (a named non-goal) and is covered by packages/contracts/scripts/prove-it.ts, not here",
  );
  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
