// Plays one real hunt on the live Sepolia game and attacks its privacy promise at every stage: a fresh
// stranger (and the player, where the player must not see) tries to open the treasure and every value
// built from it, privately and publicly, and tries every call it should not be able to make. The SDK
// refuses those opens itself, from Zama's access list, before asking the relayer. So at the end the same
// opens are sent the way an attacker who skips the SDK would, straight to Zama's relayer, after a
// positive control proves that raw path is answered when the access list allows it. Each line is PASS,
// REFUSED or SURPRISE.
//
// Run: npm run prove-it -- --player-key-file <path>    (or set PLAYER_PRIVATE_KEY)
// The player needs a little Sepolia ETH; the stranger is a fresh key every run and needs none.
// Exit code 0 only when every check passed and every attack was refused exactly as expected.
import { randomInt } from "node:crypto";
import { type Abi, type Address, type Hex, formatEther, formatUnits, isAddressEqual } from "viem";
import { generatePrivateKey } from "viem/accounts";
import {
  type Sender,
  cusdtAbi,
  describe,
  eventArgs,
  headAtLeast,
  loadAbi,
  loadDeployment,
  parseArgs,
  playerKey,
  seconds,
  sender,
  sepoliaClient,
  settled,
  stop,
  tryCall,
  zamaErrorsAbi,
  zamaInputErrors,
} from "./lib/chain.js";
import { HIT, type HuntHandles, SHOVELS, foundHandle, handlesOf, narrow, pickSquare, squareName } from "./lib/hunt.js";
import { Report } from "./lib/report.js";
import {
  type Attempt,
  type RawAnswer,
  errorChain,
  isAclPublicRefusal,
  isAclUserRefusal,
  isNetworkAclRefusal,
  makeRawPermit,
  makeSdk,
  networkRefusal,
  openPrivately,
  openRawAnswer,
  rawPublicDecrypt,
  rawUserDecrypt,
  shortRefusal,
  tryOpenPrivately,
  tryOpenPublicly,
} from "./lib/zama.js";

/** Gas the whole run may use, with room to spare, to check the player can pay before anything is sent. */
const RUN_GAS_BUDGET = 30_000_000n;
const SECONDS_PER_BLOCK = 12;

const report = new Report();
let liveHunt: bigint | undefined;

function cusdt(units: bigint): string {
  return formatUnits(units, 6);
}

function expectAclUser(attack: string, attempt: Attempt, took: string): void {
  if (attempt.opened) report.surprise(`${attack}: IT OPENED, clear value ${attempt.value}`, took);
  else if (isAclUserRefusal(attempt.error)) report.refusal(attack, shortRefusal(attempt.error), took);
  else report.surprise(`${attack}: refused, but not by Zama's access list: ${errorChain(attempt.error)}`, took);
}

function expectAclPublic(attack: string, attempt: Attempt, took: string): void {
  if (attempt.opened) report.surprise(`${attack}: IT OPENED, clear value ${attempt.value}`, took);
  else if (isAclPublicRefusal(attempt.error)) report.refusal(attack, shortRefusal(attempt.error), took);
  else report.surprise(`${attack}: refused, but not by Zama's access list: ${errorChain(attempt.error)}`, took);
}

/** A raw open must come back refused by the network for its access list; an answer is a finding. */
async function expectNetworkRefusal(attack: string, send: () => Promise<RawAnswer>): Promise<void> {
  const startedAt = Date.now();
  let answer: RawAnswer;
  try {
    answer = await send();
  } catch (error) {
    report.surprise(`${attack}: the raw request failed before the network gave a final answer: ${errorChain(error)}`, seconds(startedAt));
    return;
  }
  const took = seconds(startedAt);
  if (answer.answered) report.surprise(`${attack}: ZAMA'S NETWORK ANSWERED IT (${networkRefusal(answer)}); this is a finding`, took);
  else if (isNetworkAclRefusal(answer)) report.refusal(`by Zama's network: ${attack}`, `${networkRefusal(answer)} [raw request, no SDK pre-check]`, took);
  else report.surprise(`${attack}: refused, but not for the access list: ${networkRefusal(answer)}`, took);
}

async function expectRevert(attack: string, call: () => Promise<unknown>, expected: (name: string) => boolean, wanted: string): Promise<void> {
  const startedAt = Date.now();
  const outcome = await tryCall(call);
  const took = seconds(startedAt);
  if (!outcome.reverted) report.surprise(`${attack}: the call SUCCEEDED, expected ${wanted}`, took);
  else if (expected(outcome.name)) report.refusal(attack, `reverted ${outcome.detail}`, took);
  else report.surprise(`${attack}: reverted ${outcome.detail}, expected ${wanted}`, took);
}

async function main(): Promise<void> {
  const { options } = parseArgs(process.argv.slice(2));
  const { key, source } = playerKey(options);
  const { game, outfitter, cusdt: token } = loadDeployment();
  const gameAbi = loadAbi("SoloHunt");
  const outfitterAbi = loadAbi("Outfitter");
  const callAbi = [...gameAbi, ...zamaErrorsAbi] as Abi;

  const publicClient = await sepoliaClient();
  for (const [name, address] of [["SoloHunt", game], ["Outfitter", outfitter], ["cUSDT", token]] as const) {
    const code = await publicClient.getCode({ address });
    if (!code || code === "0x") stop(`${name} at ${address} has no code on Sepolia. Nothing was sent.`);
  }

  const player = await sender(publicClient, key);
  const stranger = await sender(publicClient, generatePrivateKey());
  const read = <T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> =>
    settled(functionName, () => publicClient.readContract({ address, abi, functionName, args, blockNumber }) as Promise<T>);

  const [revealDelay, paused, capacity, liveAlready] = await Promise.all([
    read<bigint>(game, gameAbi, "revealDelay"),
    read<boolean>(game, gameAbi, "paused"),
    read<bigint>(game, gameAbi, "capacityLeft"),
    read<bigint>(game, gameAbi, "liveHuntOf", [player.address]),
  ]);
  console.log(`Game ${game}, Outfitter ${outfitter}, cUSDT ${token} on Sepolia.`);
  console.log(`Player ${player.address} (key from ${source === "PLAYER_PRIVATE_KEY" ? "PLAYER_PRIVATE_KEY" : "--player-key-file"}).`);
  console.log(`Stranger ${stranger.address} (made fresh for this run, holds no ETH, only signs permits and makes eth_calls).`);
  if (paused) stop("The game is paused: new hunts cannot start. Nothing was sent.");
  if (capacity === 0n) stop("The bank has no capacity left for a new hunt (BankFull). Nothing was sent.");
  if (liveAlready !== 0n) {
    stop(`The player already has live hunt ${liveAlready}. Finish it, or use another player key. Nothing was sent.`);
  }
  const fees = await publicClient.estimateFeesPerGas();
  const need = RUN_GAS_BUDGET * fees.maxFeePerGas;
  const eth = await publicClient.getBalance({ address: player.address });
  if (eth < need) stop(`The player holds ${formatEther(eth)} Sepolia ETH and needs at least ${formatEther(need)}. Nothing was sent.`);
  console.log(`Player holds ${formatEther(eth)} Sepolia ETH; fee cap ${fees.maxFeePerGas} wei per gas.`);
  console.log("");

  const playerSdk = makeSdk(publicClient, player.walletClient);
  const strangerSdk = makeSdk(publicClient, stranger.walletClient);
  try {
    const { huntId, finishBlock } = await play({
      publicClient, player, stranger, playerSdk, strangerSdk, game, outfitter, token, gameAbi, outfitterAbi, callAbi, read,
    });
    console.log("");
    console.table(player.rows);
    const keyHint = source === "PLAYER_PRIVATE_KEY" ? "" : ` --player-key-file ${options.get("--player-key-file") as string}`;
    const minutes = Math.round((Number(revealDelay) * SECONDS_PER_BLOCK) / 60);
    console.log(
      `${report.summary()}. Hunt ${huntId}. Run \`npm run prove-reveal -- ${huntId}${keyHint}\` from block ${finishBlock + revealDelay} (about ${minutes} minutes).`,
    );
  } finally {
    playerSdk.terminate();
    strangerSdk.terminate();
  }
  process.exit(report.surprises > 0 ? 1 : 0);
}

type Context = {
  publicClient: Awaited<ReturnType<typeof sepoliaClient>>;
  player: Sender;
  stranger: Sender;
  playerSdk: ReturnType<typeof makeSdk>;
  strangerSdk: ReturnType<typeof makeSdk>;
  game: Address;
  outfitter: Address;
  token: Address;
  gameAbi: Abi;
  outfitterAbi: Abi;
  callAbi: Abi;
  read: <T>(address: Address, abi: Abi, functionName: string, args?: readonly unknown[], blockNumber?: bigint) => Promise<T>;
};

async function play(c: Context): Promise<{ huntId: bigint; finishBlock: bigint }> {
  const { publicClient, player, stranger, playerSdk, strangerSdk, game, outfitter, token, gameAbi, outfitterAbi, callAbi, read } = c;
  const [entryFee, outfitAmount, payoutGas] = await Promise.all([
    read<bigint>(game, gameAbi, "ENTRY_FEE"),
    read<bigint>(outfitter, outfitterAbi, "OUTFIT_AMOUNT"),
    read<bigint>(game, gameAbi, "PAYOUT_GAS"),
  ]);

  /** The player's cUSDT balance as of `block`, opened by the player through the relayer. Never held means zero. */
  async function balanceAt(block: bigint, label: string): Promise<bigint> {
    const handle = await read<Hex>(token, cusdtAbi, "confidentialBalanceOf", [player.address], block);
    if (BigInt(handle) === 0n) return 0n;
    return openPrivately(playerSdk, label, handle, token);
  }

  let startedAt = Date.now();
  const before = await balanceAt(await publicClient.getBlockNumber(), "open balance before outfit");
  report.note(`the player's decrypted cUSDT balance before outfit: ${cusdt(before)} (${seconds(startedAt)} s)`);
  startedAt = Date.now();
  const outfit = await player.mined("outfit", (nonce) =>
    player.walletClient.writeContract({ address: outfitter, abi: outfitterAbi, functionName: "outfit", args: [], nonce }),
  );
  const outfitted = await balanceAt(outfit.receipt.blockNumber, "open balance after outfit");
  report.check(
    outfitted - before === outfitAmount,
    `outfit: the player's decrypted cUSDT balance rose by exactly ${cusdt(outfitAmount)} (${cusdt(before)} to ${cusdt(outfitted)})`,
    seconds(startedAt),
    outfit.receipt.transactionHash,
  );

  startedAt = Date.now();
  const fee = await playerSdk.encrypt({ values: [{ type: "euint64", value: entryFee }], contractAddress: token, userAddress: player.address });
  const feeHandle = fee.encryptedValues[0];
  if (feeHandle === undefined) throw new Error("the SDK returned no encrypted fee");
  report.note(`encrypted the ${cusdt(entryFee)} cUSDT fee for cUSDT and the player (${seconds(startedAt)} s)`);
  startedAt = Date.now();
  const start = await player.mined("start (confidentialTransferAndCall)", (nonce) =>
    player.walletClient.writeContract({
      address: token,
      abi: cusdtAbi,
      functionName: "confidentialTransferAndCall",
      args: [game, feeHandle, fee.inputProof, "0x"],
      nonce,
    }),
  );
  const started = eventArgs(gameAbi, start.receipt, game, "HuntStarted");
  const huntId = started[0]?.huntId as bigint | undefined;
  if (started.length !== 1 || huntId === undefined) throw new Error(`start emitted ${started.length} HuntStarted events, expected 1`);
  liveHunt = huntId;
  report.check(
    isAddressEqual(started[0]!.player as Address, player.address),
    `start: HuntStarted names the player, hunt ${huntId}`,
    start.seconds,
    start.receipt.transactionHash,
  );

  // The attacks wait two confirmations and follow a fresh open the player is allowed to make, so a
  // refusal is never just a node that has not caught up with the start.
  const startBlock = start.receipt.blockNumber;
  startedAt = Date.now();
  await headAtLeast(publicClient, startBlock + 1n);
  report.note(`waited for 2 confirmations of the start (${seconds(startedAt)} s)`);
  startedAt = Date.now();
  const paidIn = await balanceAt(startBlock, "open balance after start");
  report.check(
    outfitted - paidIn === entryFee,
    `start: the player's decrypted balance fell by exactly ${cusdt(entryFee)} (${cusdt(outfitted)} to ${cusdt(paidIn)}); this fresh open is the positive control for the attacks`,
    seconds(startedAt),
  );

  const attackBlock = await headAtLeast(publicClient, startBlock + 1n);
  const handles = await handlesOf(publicClient, game, gameAbi, huntId, attackBlock);
  startedAt = Date.now();
  const { found, layoutMatches } = await foundHandle(publicClient, game, huntId, handles, attackBlock);
  report.check(layoutMatches, "the found flag handle, read from storage: the slots beside it hold exactly handlesOf's treasure, paid and winnings", seconds(startedAt));
  const secrets: [string, Hex][] = [
    ["treasure", handles.treasure],
    ["paid flag", handles.paid],
    ["found flag", found],
    ["winnings", handles.winnings],
  ];
  for (const [party, sdk] of [["stranger", strangerSdk], ["player", playerSdk]] as const) {
    for (const [name, handle] of secrets) {
      startedAt = Date.now();
      const attempt = await tryOpenPrivately(sdk, handle, game);
      expectAclUser(`the ${party} user-decrypts the live hunt's ${name}`, attempt, seconds(startedAt));
    }
  }
  startedAt = Date.now();
  expectAclPublic("anyone public-decrypts the live treasure", await tryOpenPublicly(strangerSdk, handles.treasure), seconds(startedAt));

  startedAt = Date.now();
  const strangerInput = await strangerSdk.encrypt({
    values: [{ type: "euint8", value: BigInt(randomInt(0, 256)) }],
    contractAddress: game,
    userAddress: stranger.address,
  });
  const strangerSquare = strangerInput.encryptedValues[0];
  if (strangerSquare === undefined) throw new Error("the SDK returned no encrypted square for the stranger");
  report.note(`the stranger encrypted its own square for the game and itself (${seconds(startedAt)} s)`);
  const callAs = (account: Address, functionName: string, args: readonly unknown[]) => () =>
    publicClient.simulateContract({ address: game, abi: callAbi, functionName, args, account, blockNumber: attackBlock });
  await expectRevert(
    "the stranger digs the player's hunt with its own valid input",
    callAs(stranger.address, "dig", [huntId, strangerSquare, strangerInput.inputProof]),
    (name) => name === "NotPlayer",
    "NotPlayer",
  );
  await expectRevert("the stranger finishes the player's live hunt", callAs(stranger.address, "finish", [huntId]), (n) => n === "NotYetFinishable", "NotYetFinishable");
  await expectRevert("the stranger requests the reveal of a live hunt", callAs(stranger.address, "requestReveal", [huntId]), (n) => n === "NotFinished", "NotFinished");
  await expectRevert("the stranger publishes the player's live hunt", callAs(stranger.address, "publish", [huntId]), (n) => n === "NotPlayer", "NotPlayer");

  startedAt = Date.now();
  const ownInput = await playerSdk.encrypt({ values: [{ type: "euint8", value: BigInt(randomInt(0, 256)) }], contractAddress: game, userAddress: player.address });
  const ownSquare = ownInput.encryptedValues[0];
  if (ownSquare === undefined) throw new Error("the SDK returned no encrypted square for the player");
  report.note(`the player encrypted a square for the game and itself (${seconds(startedAt)} s)`);
  await expectRevert("the player digs with an empty proof", callAs(player.address, "dig", [huntId, ownSquare, "0x"]), (n) => n === "EmptyProof", "EmptyProof");
  await expectRevert(
    "the player digs with an input encrypted for the stranger's address",
    callAs(player.address, "dig", [huntId, strangerSquare, strangerInput.inputProof]),
    (name) => zamaInputErrors.has(name),
    "an error from Zama's input verifier",
  );

  // Every shovel is its own transaction, and after a hit the rest re-dig that square, so the public
  // trace does not show where the hunt was won (threat model C6.2).
  let candidates = Array.from({ length: 256 }, (_, square) => square);
  let hitIndex = -1;
  let repeatSquare = -1;
  const opened: { handle: Hex; clue: number }[] = [];
  for (let index = 0; index < SHOVELS; index++) {
    const padding = repeatSquare >= 0;
    const square = padding ? repeatSquare : pickSquare(candidates);
    startedAt = Date.now();
    const input = await playerSdk.encrypt({ values: [{ type: "euint8", value: BigInt(square) }], contractAddress: game, userAddress: player.address });
    const squareHandle = input.encryptedValues[0];
    if (squareHandle === undefined) throw new Error("the SDK returned no encrypted square");
    const dig = await player.mined(`dig ${index + 1}${padding ? " (padding)" : ""}`, (nonce) =>
      player.walletClient.writeContract({ address: game, abi: gameAbi, functionName: "dig", args: [huntId, squareHandle, input.inputProof], nonce }),
    );
    const dug = eventArgs(gameAbi, dig.receipt, game, "Dug");
    if (dug.length !== 1 || Number(dug[0]!.digIndex) !== index) throw new Error(`dig ${index + 1} emitted an unexpected Dug event`);
    const clueHandle = dug[0]!.clue as Hex;
    const clue = Number(await openPrivately(playerSdk, `open clue ${index + 1}`, clueHandle, game));
    opened.push({ handle: clueHandle, clue });
    const what = padding ? ` (padding: re-dig of ${squareName(square)}, an already dug square)` : `: square ${squareName(square)}`;
    report.check(clue >= 0 && clue <= HIT, `dig ${index + 1}${what}, the player opened clue ${clue}`, seconds(startedAt), dig.receipt.transactionHash);

    startedAt = Date.now();
    expectAclUser(`the stranger user-decrypts clue ${index + 1}`, await tryOpenPrivately(strangerSdk, clueHandle, game), seconds(startedAt));

    if (padding) continue;
    if (clue === HIT) {
      hitIndex = index;
      repeatSquare = square;
      report.note(`hit on dig ${index + 1}; the remaining shovels re-dig this square, as the site does`);
      continue;
    }
    candidates = narrow(candidates, square, clue);
    report.note(`${candidates.length} squares can still hold the treasure`);
    if (candidates.length === 0) {
      report.surprise("the clues so far fit no square under the published clue rule; the rest of the shovels re-dig the last square", "0.0");
      repeatSquare = square;
    }
  }

  // No gas limit is given: viem's own estimate has to cover the payout floor, as a wallet's would.
  const floor = payoutGas + payoutGas / 63n + 10_000n;
  startedAt = Date.now();
  const finish = await player.mined("finish", (nonce) =>
    player.walletClient.writeContract({ address: game, abi: gameAbi, functionName: "finish", args: [huntId], nonce }),
  );
  liveHunt = undefined;
  const finished = eventArgs(gameAbi, finish.receipt, game, "HuntFinished");
  report.check(
    finished.length === 1 && finished[0]!.payoutDeferred === false && isAddressEqual(finished[0]!.player as Address, player.address),
    `finish: HuntFinished names the player with deferred false; viem chose gas limit ${finish.gasLimit} on its own (floor ${floor}, ${finish.receipt.gasUsed} used)`,
    finish.seconds,
    finish.receipt.transactionHash,
  );
  startedAt = Date.now();
  const prize = hitIndex >= 0 ? await read<bigint>(game, gameAbi, "prizeForDig", [BigInt(hitIndex)]) : 0n;
  const paidOut = await balanceAt(finish.receipt.blockNumber, "open balance after finish");
  const expected = hitIndex >= 0 ? `prizeForDig(${hitIndex}) = ${cusdt(prize)}` : "0 (no hit)";
  report.check(
    paidOut - paidIn === prize,
    `finish: the player's decrypted balance rose by exactly ${expected} (${cusdt(paidIn)} to ${cusdt(paidOut)})`,
    seconds(startedAt),
  );

  const closedBlock = await headAtLeast(publicClient, finish.receipt.blockNumber);
  const closed = await handlesOf(publicClient, game, gameAbi, huntId, closedBlock);
  startedAt = Date.now();
  expectAclUser("the stranger user-decrypts the finished hunt's winnings", await tryOpenPrivately(strangerSdk, closed.winnings, game), seconds(startedAt));
  const atClose = (functionName: string) => () =>
    publicClient.simulateContract({ address: game, abi: callAbi, functionName, args: [huntId], account: stranger.address, blockNumber: closedBlock });
  await expectRevert("the stranger claims a payout that was never deferred", atClose("claimPayout"), (n) => n === "NoPayoutPending", "NoPayoutPending");
  await expectRevert("the stranger requests the reveal right after the finish", atClose("requestReveal"), (n) => n === "RevealTooEarly", "RevealTooEarly");

  const firstClue = opened[0];
  if (firstClue === undefined) throw new Error("no clue was opened, so the raw path has no positive control");
  await rawAttacks(c, closed, firstClue);
  return { huntId, finishBlock: finish.receipt.blockNumber };
}

/**
 * The opens above, sent as an attacker who skips the SDK would: each party signs its own permit with
 * its SDK, but the request goes straight to Zama's relayer with no access-list pre-check in front of it.
 * The hunt is finished and not yet revealed, so every target is still secret from these parties.
 */
async function rawAttacks(c: Context, closed: HuntHandles, firstClue: { handle: Hex; clue: number }): Promise<void> {
  const { publicClient, player, stranger, playerSdk, strangerSdk, game } = c;
  let startedAt = Date.now();
  const playerPermit = await makeRawPermit(playerSdk, player.address, game);
  const strangerPermit = await makeRawPermit(strangerSdk, stranger.address, game);
  report.note(`the player and the stranger each signed their own user-decrypt permit for the game (${seconds(startedAt)} s)`);

  // Positive control first: a raw path the network would refuse anyway proves nothing about the attacks.
  startedAt = Date.now();
  let control: RawAnswer;
  try {
    control = await rawUserDecrypt(playerPermit, firstClue.handle, game);
  } catch (error) {
    report.surprise(`positive control: the player's raw user-decrypt of their own clue 1 failed: ${errorChain(error)}; raw attacks skipped, they would prove nothing`, seconds(startedAt));
    return;
  }
  if (!control.answered) {
    report.surprise(`positive control: the player's raw user-decrypt of their own clue 1 was refused: ${networkRefusal(control)}; raw attacks skipped, they would prove nothing`, seconds(startedAt));
    return;
  }
  let raw: Awaited<ReturnType<typeof openRawAnswer>>;
  try {
    raw = await openRawAnswer(playerSdk, playerPermit, control, firstClue.handle, game);
  } catch (error) {
    report.surprise(`positive control: the network answered (${control.http}) but the SDK could not open the shares: ${errorChain(error)}; raw attacks skipped`, seconds(startedAt));
    return;
  }
  const controlHeld = report.check(
    raw.sameRequest && raw.value === BigInt(firstClue.clue),
    `positive control: the player's raw user-decrypt of their own clue 1, no SDK pre-check, was answered by Zama's network (${control.http}, ${control.items} key-holder shares); the SDK checked and opened those shares to ${raw.value}, the clue it gave the player (${firstClue.clue}), and its own request for the same permit ${raw.sameRequest ? "matches" : "DOES NOT MATCH"} the raw one field for field`,
    seconds(startedAt),
  );
  if (!controlHeld) {
    report.note("raw attacks skipped: the raw path failed its positive control, so its refusals would prove nothing");
    return;
  }

  const strangerTargets: [string, Hex][] = [
    ["treasure", closed.treasure],
    ["paid flag", closed.paid],
    ["winnings", closed.winnings],
    ["clue 1 (the one the network just answered for the player)", firstClue.handle],
  ];
  for (const [name, handle] of strangerTargets) {
    await expectNetworkRefusal(`the stranger's raw user-decrypt of the ${name}`, () => rawUserDecrypt(strangerPermit, handle, game));
  }
  await expectNetworkRefusal("the player's raw user-decrypt of the treasure", () => rawUserDecrypt(playerPermit, closed.treasure, game));
  await expectNetworkRefusal("anyone's raw public-decrypt of the treasure before the reveal", () => rawPublicDecrypt(publicClient, closed.treasure));
}

main().catch((error: unknown) => {
  console.log("");
  console.log(`prove-it stopped: ${describe(error)}`);
  console.log(report.summary());
  if (liveHunt !== undefined) {
    console.log(`Hunt ${liveHunt} is still live. The player can finish it, or anyone can once its dig window closes.`);
  }
  process.exit(1);
});
