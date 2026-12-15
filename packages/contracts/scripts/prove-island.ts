// Plays one real round on the live Sepolia island and attacks its promise at every stage. The promise: a
// clue belongs to the player who paid for it, the pot goes to the first finder, and nobody can hurry or
// redirect that. A fresh rival tries to open the treasure, the player's squares, clues and counted flag,
// privately and publicly, and tries every call it should not be able to make. The SDK refuses those opens
// itself, from Zama's access list, before asking the relayer. So at the end the same opens are sent the way
// an attacker who skips the SDK would, straight to Zama's relayer, after a positive control proves that raw
// path is answered when the access list allows it. Each line is PASS, REFUSED or SURPRISE.
//
// Run: npm run prove-island -- --player-key-file <path>    (or set PLAYER_PRIVATE_KEY)
// The player needs a little Sepolia ETH; the rival is a fresh key every run and needs none.
// Exit code 0 only when every check passed and every attack was refused exactly as expected.
import { randomInt } from "node:crypto";
import { type Abi, type Address, type Hex, formatEther, formatUnits, isAddressEqual, parseAbi } from "viem";
import { generatePrivateKey } from "viem/accounts";
import {
  cusdtAbi,
  describe,
  eventArgs,
  loadAbi,
  loadDeployment,
  loadIsland,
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
import { HIT, SHOVELS, narrow, pickSquare, squareName } from "./lib/hunt.js";
import { Report } from "./lib/report.js";
import {
  type Attempt,
  type RawAnswer,
  clearOf,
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
  verifyOnChain,
  withRetry,
} from "./lib/zama.js";

/** Gas the whole run may use, with room to spare, to check the player can pay before anything is sent. */
const RUN_GAS_BUDGET = 40_000_000n;
const MAX_BOOKS = 3;
const UNCOUNTED_CLUE = 7;
const SECONDS_PER_BLOCK = 12;
const outfitterAbi = parseAbi(["function outfit()"]);
/** Errors of Zama's key-holder verifier, so a refused settle decodes to a name instead of a bare selector. */
const kmsErrorsAbi = parseAbi([
  "error KMSInvalidSigner(address invalidSigner)",
  "error KMSSignatureThresholdNotReached(uint256 numSignatures)",
  "error KMSZeroSignature()",
  "error InvalidKMSSignatures()",
  "error DeserializingDecryptionProofFail()",
  "error DeserializingExtraDataFail()",
  "error EmptyDecryptionProof()",
  "error UnsupportedExtraDataVersion(uint8 version)",
  "error InvalidKMSContext(uint256 kmsContextId)",
]);
const signatureErrors = new Set<string>(kmsErrorsAbi.map((item) => item.name));

const report = new Report();
const cusdt = (units: bigint): string => formatUnits(units, 6);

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
  const { outfitter, cusdt: token } = loadDeployment();
  const island = loadIsland();
  const abi = loadAbi("SharedIsland");
  const callAbi = [...abi, ...zamaErrorsAbi, ...kmsErrorsAbi] as Abi;

  const publicClient = await sepoliaClient();
  for (const [name, address] of [["SharedIsland", island], ["Outfitter", outfitter], ["cUSDT", token]] as const) {
    const code = await publicClient.getCode({ address });
    if (!code || code === "0x") stop(`${name} at ${address} has no code on Sepolia. Nothing was sent.`);
  }
  const player = await sender(publicClient, key);
  const rival = await sender(publicClient, generatePrivateKey());
  const read = <T>(functionName: string, args: readonly unknown[] = [], blockNumber?: bigint): Promise<T> =>
    settled(functionName, () => publicClient.readContract({ address: island, abi, functionName, args, blockNumber }) as Promise<T>);
  const simulate = (account: Address, functionName: string, args: readonly unknown[], blockNumber?: bigint) => () =>
    publicClient.simulateContract({ address: island, abi: callAbi, functionName, args, account, blockNumber });

  const [revealDelay, paused, roundId, entryFee, potShare, nextShare] = await Promise.all([
    read<bigint>("revealDelay"),
    read<boolean>("paused"),
    read<bigint>("openRoundId"),
    read<bigint>("ENTRY_FEE"),
    read<bigint>("POT_SHARE"),
    read<bigint>("NEXT_SHARE"),
  ]);
  console.log(`Island ${island}, Outfitter ${outfitter}, cUSDT ${token} on Sepolia.`);
  console.log(`Player ${player.address} (key from ${source === "PLAYER_PRIVATE_KEY" ? "PLAYER_PRIVATE_KEY" : "--player-key-file"}).`);
  console.log(`Rival ${rival.address} (made fresh for this run, holds no ETH, only signs permits and makes eth_calls).`);
  if (paused) stop("The island is paused: new books cannot be bought. Nothing was sent.");
  if (roundId === 0n) stop("No round is open. Anyone can open one with openRound(). Nothing was sent.");
  const fees = await publicClient.estimateFeesPerGas();
  const eth = await publicClient.getBalance({ address: player.address });
  if (eth < RUN_GAS_BUDGET * fees.maxFeePerGas) stop(`The player holds ${formatEther(eth)} Sepolia ETH and needs at least ${formatEther(RUN_GAS_BUDGET * fees.maxFeePerGas)}. Nothing was sent.`);
  console.log(`Player holds ${formatEther(eth)} Sepolia ETH; fee cap ${fees.maxFeePerGas} wei per gas.\n`);

  const playerSdk = makeSdk(publicClient, player.walletClient);
  const rivalSdk = makeSdk(publicClient, rival.walletClient);
  const openPublicly = async (label: string, handle: Hex): Promise<{ value: bigint; proof: Hex; took: string }> => {
    const startedAt = Date.now();
    const opened = await withRetry(label, (timeout) => rivalSdk.decryption.decryptPublicValues([handle], { timeout }));
    const value = clearOf(opened.clearValues, handle);
    const verdict = await verifyOnChain(publicClient, [handle], [value], opened.decryptionProof);
    if (!verdict.verified) throw new Error(`${label}: the key holders' signatures did not verify on chain (${verdict.detail})`);
    return { value, proof: opened.decryptionProof, took: seconds(startedAt) };
  };
  const balance = async (label: string): Promise<bigint> => {
    const handle = await settled("balance handle", () =>
      publicClient.readContract({ address: token, abi: cusdtAbi, functionName: "confidentialBalanceOf", args: [player.address] }),
    );
    return openPrivately(playerSdk, label, handle, token);
  };
  const enter = async (step: string) => {
    const fee = await playerSdk.encrypt({ values: [{ type: "euint64", value: entryFee }], contractAddress: token, userAddress: player.address });
    const feeHandle = fee.encryptedValues[0];
    if (feeHandle === undefined) throw new Error("the SDK returned no encrypted fee");
    const mined = await player.mined(step, (nonce) =>
      player.walletClient.writeContract({ address: token, abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [island, feeHandle, fee.inputProof, "0x"], nonce }),
    );
    const bought = eventArgs(abi, mined.receipt, island, "BookBought")[0];
    if (bought === undefined) throw new Error("the entry emitted no BookBought event");
    return { mined, bookId: Number(bought.bookId), pot: bought.pot as Hex, sameRound: bought.roundId === roundId && isAddressEqual(bought.player as Address, player.address) };
  };

  try {
    // Stage 1: the open round, before anyone the script controls has paid.
    let startedAt = Date.now();
    const [treasure, , potHandle] = await read<[Hex, Hex, Hex]>("roundHandlesOf", [roundId]);
    for (const [party, sdk] of [["rival", rivalSdk], ["player", playerSdk]] as const) {
      startedAt = Date.now();
      expectAclUser(`the ${party} user-decrypts the open round's treasure`, await tryOpenPrivately(sdk, treasure, island), seconds(startedAt));
    }
    startedAt = Date.now();
    expectAclPublic("anyone public-decrypts the open round's treasure", await tryOpenPublicly(rivalSdk, treasure), seconds(startedAt));
    const potAtStart = await openPublicly("public decrypt of the pot", potHandle);
    report.pass(`round ${roundId}: anyone reads the pot, ${cusdt(potAtStart.value)} cUSDT, and the key holders' signatures on it verify on chain`, potAtStart.took);

    // Stage 2: a book.
    const outfit = await player.mined("outfit", (nonce) => player.walletClient.writeContract({ address: outfitter, abi: outfitterAbi, functionName: "outfit", args: [], nonce }));
    const holding = await balance("open balance after outfit");
    report.note(`outfit mined (${outfit.seconds} s); the player's decrypted cUSDT balance: ${cusdt(holding)}`);

    let pot = potAtStart.value;
    let counted = 0n;
    let candidates = Array.from({ length: 256 }, (_, square) => square);
    let won: { bookId: number; digIndex: number; proof: Hex; block: bigint } | undefined;
    let zero: { bookId: number; digIndex: number; proof: Hex } | undefined;
    let firstClue: { handle: Hex; clue: number } | undefined;
    let firstSquare: Hex | undefined;
    let countedFlag: Hex | undefined;
    let paidIn = holding;

    for (let bookNumber = 1; bookNumber <= MAX_BOOKS && won === undefined; bookNumber++) {
      const entry = await enter("enter (confidentialTransferAndCall)");
      const { bookId } = entry;
      report.check(entry.sameRound, `enter: book ${bookId} bought in round ${roundId} for the player, in one transaction through cUSDT`, entry.mined.seconds, entry.mined.receipt.transactionHash);
      const potNow = await openPublicly("public decrypt of the pot after the entry", entry.pot);
      report.check(potNow.value === pot + potShare, `the pot rose by exactly ${cusdt(potShare)} cUSDT (${cusdt(pot)} to ${cusdt(potNow.value)}), readable by anyone ${potNow.took} s after the entry`, potNow.took);
      pot = potNow.value;
      counted++;
      startedAt = Date.now();
      const after = await balance("open balance after the entry");
      report.check(paidIn - after === entryFee, `the player's decrypted balance fell by exactly ${cusdt(entryFee)} cUSDT (${cusdt(paidIn)} to ${cusdt(after)})`, seconds(startedAt));
      paidIn = after;

      if (countedFlag === undefined) {
        [countedFlag] = await read<[Hex, Hex[], Hex[], Hex[]]>("bookHandlesOf", [bookId]);
        startedAt = Date.now();
        expectAclUser("the rival user-decrypts the player's counted flag", await tryOpenPrivately(rivalSdk, countedFlag, island), seconds(startedAt));
        startedAt = Date.now();
        expectAclPublic("anyone public-decrypts the player's counted flag", await tryOpenPublicly(rivalSdk, countedFlag), seconds(startedAt));

        startedAt = Date.now();
        const rivalInput = await rivalSdk.encrypt({ values: [{ type: "euint8", value: BigInt(randomInt(0, 256)) }], contractAddress: island, userAddress: rival.address });
        const rivalSquare = rivalInput.encryptedValues[0];
        const ownInput = await playerSdk.encrypt({ values: [{ type: "euint8", value: BigInt(randomInt(0, 256)) }], contractAddress: island, userAddress: player.address });
        const ownSquare = ownInput.encryptedValues[0];
        if (rivalSquare === undefined || ownSquare === undefined) throw new Error("the SDK returned no encrypted square");
        report.note(`the rival and the player each encrypted a square for the island and themselves (${seconds(startedAt)} s)`);
        const at = entry.mined.receipt.blockNumber;
        await expectRevert("the rival digs with the player's book and its own valid input", simulate(rival.address, "dig", [bookId, rivalSquare, rivalInput.inputProof], at), (n) => n === "NotPlayer", "NotPlayer");
        await expectRevert("the player digs with an empty proof", simulate(player.address, "dig", [bookId, ownSquare, "0x"], at), (n) => n === "EmptyProof", "EmptyProof");
        await expectRevert(
          "the player digs with a square the rival encrypted: a copied input is bound to the one who made it",
          simulate(player.address, "dig", [bookId, rivalSquare, rivalInput.inputProof], at),
          (n) => zamaInputErrors.has(n),
          "an error from Zama's input verifier",
        );
        await expectRevert("the rival publishes the player's book", simulate(rival.address, "publish", [bookId], at), (n) => n === "NotPlayer", "NotPlayer");
        await expectRevert("the player publishes a book while its round is open", simulate(player.address, "publish", [bookId], at), (n) => n === "NotRevealed", "NotRevealed");
        await expectRevert("the rival requests the reveal of the open round", simulate(rival.address, "requestReveal", [roundId], at), (n) => n === "NotSettled", "NotSettled");
        await expectRevert("the rival settles a book that has not dug", simulate(rival.address, "settle", [bookId, 0, bookId, "0x"], at), (n) => n === "NoSuchDig", "NoSuchDig");
      }

      // Stage 3: dig with real clues until the treasure is found.
      for (let digIndex = 0; digIndex < SHOVELS && won === undefined; digIndex++) {
        const square = pickSquare(candidates);
        startedAt = Date.now();
        const input = await playerSdk.encrypt({ values: [{ type: "euint8", value: BigInt(square) }], contractAddress: island, userAddress: player.address });
        const squareHandle = input.encryptedValues[0];
        if (squareHandle === undefined) throw new Error("the SDK returned no encrypted square");
        const dug = await player.mined(`dig ${digIndex + 1} of book ${bookId}`, (nonce) =>
          player.walletClient.writeContract({ address: island, abi, functionName: "dig", args: [bookId, squareHandle, input.inputProof], nonce }),
        );
        const event = eventArgs(abi, dug.receipt, island, "Dug")[0];
        if (event === undefined) throw new Error("the dig emitted no Dug event");
        const clue = Number(await openPrivately(playerSdk, `open clue ${digIndex + 1}`, event.clue as Hex, island));
        if (clue === UNCOUNTED_CLUE) throw new Error(`book ${bookId} was not counted: the clue is the constant ${UNCOUNTED_CLUE}`);
        const marker = await openPublicly(`public decrypt of the marker after dig ${digIndex + 1}`, event.marker as Hex);

        if (firstClue === undefined) {
          firstClue = { handle: event.clue as Hex, clue };
          const [, squares] = await read<[Hex, Hex[], Hex[], Hex[]]>("bookHandlesOf", [bookId], dug.receipt.blockNumber);
          firstSquare = squares[0];
          if (firstSquare === undefined) throw new Error("the book has no stored square after its first dig");
          const targets: [string, Hex][] = [["first clue", firstClue.handle], ["first dug square", firstSquare]];
          for (const [name, handle] of targets) {
            startedAt = Date.now();
            expectAclUser(`the rival user-decrypts the player's ${name}`, await tryOpenPrivately(rivalSdk, handle, island), seconds(startedAt));
            startedAt = Date.now();
            expectAclPublic(`anyone public-decrypts the player's ${name}`, await tryOpenPublicly(rivalSdk, handle), seconds(startedAt));
          }
        }

        if (clue === HIT) {
          report.check(marker.value === BigInt(bookId), `dig ${digIndex + 1} on ${squareName(square)}: the clue is Found, and the public marker names book ${marker.value} (marker readable in ${marker.took} s)`, seconds(startedAt), dug.receipt.transactionHash);
          won = { bookId, digIndex, proof: marker.proof, block: dug.receipt.blockNumber };
        } else {
          report.check(marker.value === 0n, `dig ${digIndex + 1} on ${squareName(square)}: clue ${clue}, and the public marker still reads 0 (marker readable in ${marker.took} s)`, seconds(startedAt), dug.receipt.transactionHash);
          zero ??= { bookId, digIndex, proof: marker.proof };
          candidates = narrow(candidates, square, clue);
          report.note(`${candidates.length} squares still possible`);
        }
      }
    }
    if (won === undefined) throw new Error(`the treasure was not found within ${MAX_BOOKS} books`);

    // Stage 4: won and not yet settled. Nobody can redirect or forge the win, and a late fee comes back.
    const wonArgs = [won.bookId, won.digIndex, won.bookId, won.proof] as const;
    await expectRevert("the rival settles with the winning proof but another book's number", simulate(rival.address, "settle", [won.bookId, won.digIndex, won.bookId + 1, won.proof], won.block), (n) => signatureErrors.has(n), "a signature error from Zama's verifier");
    await expectRevert("the rival settles the winning dig with a value of zero", simulate(rival.address, "settle", [won.bookId, won.digIndex, 0, won.proof], won.block), (n) => n === "NotWon", "NotWon");
    if (zero !== undefined) {
      await expectRevert("the rival settles an earlier, losing dig with the winning proof", simulate(rival.address, "settle", [zero.bookId, zero.digIndex, won.bookId, won.proof], won.block), (n) => signatureErrors.has(n), "a signature error from Zama's verifier");
      await expectRevert("the rival settles a losing dig with that dig's own proof and its own book number", simulate(rival.address, "settle", [zero.bookId, zero.digIndex, zero.bookId, zero.proof], won.block), (n) => signatureErrors.has(n), "a signature error from Zama's verifier");
    } else {
      report.note("the first dig hit, so there is no losing dig to try a settle against");
    }
    startedAt = Date.now();
    const strangerSettle = await tryCall(simulate(rival.address, "settle", wonArgs, won.block));
    report.check(!strangerSettle.reverted, "a stranger's settle with the true proof would go through: anyone may settle, and only the finder can be paid", seconds(startedAt));

    const late = await enter("enter after the winning dig");
    const potLate = await openPublicly("public decrypt of the pot after the late entry", late.pot);
    startedAt = Date.now();
    const afterLate = await balance("open balance after the late entry");
    report.check(
      afterLate === paidIn && potLate.value === pot,
      `a fee sent after the winning dig came back by itself: the balance is still ${cusdt(afterLate)} cUSDT and the pot still ${cusdt(potLate.value)} (book ${late.bookId} was not counted)`,
      seconds(startedAt),
      late.mined.receipt.transactionHash,
    );

    // Stage 5: settle.
    const settle = await player.mined("settle", (nonce) => player.walletClient.writeContract({ address: island, abi, functionName: "settle", args: wonArgs, nonce }));
    const wonEvent = eventArgs(abi, settle.receipt, island, "RoundWon")[0];
    report.check(
      wonEvent !== undefined && wonEvent.roundId === roundId && Number(wonEvent.winningBook) === won.bookId && isAddressEqual(wonEvent.winner as Address, player.address) && wonEvent.payoutDeferred === false,
      `settle: the contract accepted the key holders' signed marker, closed round ${roundId} and named the player as winner`,
      settle.seconds,
      settle.receipt.transactionHash,
    );
    startedAt = Date.now();
    const afterSettle = await balance("open balance after settle");
    report.check(afterSettle - afterLate === pot, `the pot arrived: the player's decrypted balance rose by exactly ${cusdt(pot)} cUSDT (${cusdt(afterLate)} to ${cusdt(afterSettle)})`, seconds(startedAt));
    const nextRound = await read<bigint>("openRoundId", [], settle.receipt.blockNumber);
    const [, , nextPotHandle] = await read<[Hex, Hex, Hex]>("roundHandlesOf", [nextRound], settle.receipt.blockNumber);
    const nextPot = await openPublicly("public decrypt of the next round's pot", nextPotHandle);
    report.check(nextRound === roundId + 1n && nextPot.value === counted * nextShare, `round ${nextRound} opened in the same transaction with ${cusdt(nextPot.value)} cUSDT in its pot: the tenth set aside from ${counted} counted book(s)`, nextPot.took);

    // Stage 6: after the settle.
    const closed = settle.receipt.blockNumber;
    await expectRevert("the rival settles the round a second time", simulate(rival.address, "settle", wonArgs, closed), (n) => n === "RoundNotOpen", "RoundNotOpen");
    await expectRevert("the rival claims a payout that was never deferred", simulate(rival.address, "claimPayout", [roundId], closed), (n) => n === "NoPayoutPending", "NoPayoutPending");
    await expectRevert("the rival requests the reveal right after the settle", simulate(rival.address, "requestReveal", [roundId], closed), (n) => n === "RevealTooEarly", "RevealTooEarly");
    await expectRevert("the player publishes a book before the round's reveal", simulate(player.address, "publish", [won.bookId], closed), (n) => n === "NotRevealed", "NotRevealed");
    startedAt = Date.now();
    expectAclPublic("anyone public-decrypts the settled round's treasure before its reveal", await tryOpenPublicly(rivalSdk, treasure), seconds(startedAt));
    const [nextTreasure] = await read<[Hex, Hex, Hex]>("roundHandlesOf", [nextRound], closed);
    startedAt = Date.now();
    expectAclUser("the winner user-decrypts the next round's treasure", await tryOpenPrivately(playerSdk, nextTreasure, island), seconds(startedAt));

    if (firstClue === undefined || firstSquare === undefined || countedFlag === undefined) throw new Error("no clue was opened, so the raw path has no positive control");
    await rawAttacks({ publicClient, playerSdk, rivalSdk, player: player.address, rival: rival.address, island, treasure, firstClue, firstSquare, countedFlag });

    console.log("");
    console.table(player.rows);
    const keyHint = source === "PLAYER_PRIVATE_KEY" ? "" : ` --player-key-file ${options.get("--player-key-file") as string}`;
    const minutes = Math.round((Number(revealDelay) * SECONDS_PER_BLOCK) / 60);
    console.log(`${report.summary()}. Round ${roundId}, book ${won.bookId}. Run \`npm run prove-island-reveal -- ${roundId}${keyHint}\` from block ${closed + revealDelay} (about ${minutes} minutes).`);
  } finally {
    playerSdk.terminate();
    rivalSdk.terminate();
  }
  process.exit(report.surprises > 0 ? 1 : 0);
}

type RawContext = {
  publicClient: Awaited<ReturnType<typeof sepoliaClient>>;
  playerSdk: ReturnType<typeof makeSdk>;
  rivalSdk: ReturnType<typeof makeSdk>;
  player: Address;
  rival: Address;
  island: Address;
  treasure: Hex;
  firstClue: { handle: Hex; clue: number };
  firstSquare: Hex;
  countedFlag: Hex;
};

/**
 * The opens above, sent as an attacker who skips the SDK would: each party signs its own permit with its
 * SDK, but the request goes straight to Zama's relayer with no access-list pre-check in front of it. The
 * round is settled and not yet revealed, so every target is still secret from these parties.
 */
async function rawAttacks(c: RawContext): Promise<void> {
  let startedAt = Date.now();
  const playerPermit = await makeRawPermit(c.playerSdk, c.player, c.island);
  const rivalPermit = await makeRawPermit(c.rivalSdk, c.rival, c.island);
  report.note(`the player and the rival each signed their own user-decrypt permit for the island (${seconds(startedAt)} s)`);

  // Positive control first: a raw path the network would refuse anyway proves nothing about the attacks.
  startedAt = Date.now();
  let control: RawAnswer;
  try {
    control = await rawUserDecrypt(playerPermit, c.firstClue.handle, c.island);
  } catch (error) {
    report.surprise(`positive control: the player's raw user-decrypt of their own first clue failed: ${errorChain(error)}; raw attacks skipped, they would prove nothing`, seconds(startedAt));
    return;
  }
  if (!control.answered) {
    report.surprise(`positive control: the player's raw user-decrypt of their own first clue was refused: ${networkRefusal(control)}; raw attacks skipped, they would prove nothing`, seconds(startedAt));
    return;
  }
  let raw: Awaited<ReturnType<typeof openRawAnswer>>;
  try {
    raw = await openRawAnswer(c.playerSdk, playerPermit, control, c.firstClue.handle, c.island);
  } catch (error) {
    report.surprise(`positive control: the network answered (${control.http}) but the SDK could not open the shares: ${errorChain(error)}; raw attacks skipped`, seconds(startedAt));
    return;
  }
  const controlHeld = report.check(
    raw.sameRequest && raw.value === BigInt(c.firstClue.clue),
    `positive control: the player's raw user-decrypt of their own first clue, no SDK pre-check, was answered by Zama's network (${control.http}, ${control.items} key-holder shares) and opens to ${raw.value}, the clue the SDK gave`,
    seconds(startedAt),
  );
  if (!controlHeld) {
    report.note("raw attacks skipped: the raw path failed its positive control, so its refusals would prove nothing");
    return;
  }

  const rivalTargets: [string, Hex][] = [
    ["player's first clue (the one the network just answered for the player)", c.firstClue.handle],
    ["player's first dug square", c.firstSquare],
    ["player's counted flag", c.countedFlag],
    ["settled round's treasure", c.treasure],
  ];
  for (const [name, handle] of rivalTargets) {
    await expectNetworkRefusal(`the rival's raw user-decrypt of the ${name}`, () => rawUserDecrypt(rivalPermit, handle, c.island));
  }
  await expectNetworkRefusal("the player's raw user-decrypt of the treasure", () => rawUserDecrypt(playerPermit, c.treasure, c.island));
  await expectNetworkRefusal("anyone's raw public-decrypt of the treasure before the reveal", () => rawPublicDecrypt(c.publicClient, c.treasure));
  await expectNetworkRefusal("anyone's raw public-decrypt of the player's first clue", () => rawPublicDecrypt(c.publicClient, c.firstClue.handle));
}

main().catch((error: unknown) => {
  console.log("");
  console.log(`prove-island stopped: ${describe(error)}`);
  console.log(report.summary());
  process.exit(1);
});
