// I2.1 to I2.4, I3.3, I5.1: the pot goes to the first counted dig on the treasure, once, whoever settles;
// a later dig cannot cancel the winner's proof; a fee that lands after the winning dig comes back.
// How it could fail: a settle that accepts a forged or foreign marker, pays the caller, runs twice, or can be
// starved by free digs that keep replacing the marker; a late fee that is kept; a gas limit that pushes the
// winner onto the slower claim path.
// The security wallet wins the open round for real with the greedy solver, and then, before settling, tries
// everything on its own win: free digs to move the marker, a late fee, forged settles by eth_call from a
// stranger's address. It settles last, with the first proof. Live, on Sepolia.
import { isAddressEqual } from "viem";
import { cusdtAbi } from "./lib/chain.js";
import { balanceHandle, openBalances, openCampaign } from "./lib/campaign.js";
import { CUSDT_UNIT, UNCOUNTED_CLUE, digBook, enter, island, publicValue, readIsland, roundHandles, roundOf, solveRound } from "./lib/island.js";
import { Attack } from "./lib/report.js";
import { keyHoldersSigned, openPrivately, openPublicly } from "./lib/zama.js";

const attack = new Attack("I2", "i2-settle", "the pot goes to the first counted hit, once, and nobody can forge, redirect, starve or delay it");
const SIGNATURE_ERRORS = ["KMSInvalidSigner", "InvalidKMSSignatures", "KMSSignatureThresholdNotReached", "KMSZeroSignature", "DeserializingDecryptionProofFail", "EmptyDecryptionProof"];
const cusdt = (units: bigint): string => `${Number(units) / 1e6} cUSDT`;

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain, sdk } = c;
  const { scope, wallet } = chain;
  const stranger = chain.throwaway().account.address;
  const roundId = await readIsland<bigint>(chain, "openRoundId");
  if (roundId === 0n) throw new Error("no round is open on the island");
  const [potShare, nextShare] = await Promise.all([readIsland<bigint>(chain, "POT_SHARE"), readIsland<bigint>(chain, "NEXT_SHARE")]);

  let [held] = await openBalances(c, [await balanceHandle(c)]);
  if (held === undefined || held < 20n * CUSDT_UNIT) {
    const mined = await chain.send("outfit", { address: scope.outfitter, abi: chain.outfitterAbi, functionName: "outfit" });
    await chain.headAtLeast(mined.receipt.blockNumber + 1n);
    [held] = await openBalances(c, [await balanceHandle(c)]);
  }
  attack.note(`the security wallet ${wallet.address} holds ${cusdt(held!)}`);
  const potAtStart = await publicValue(chain, sdk, "public decrypt of the pot", (await roundHandles(chain, roundId)).pot);

  // The win.
  const win = await solveRound(chain, sdk);
  const books = win.entries.length;
  attack.held(`the wallet found the treasure on dig ${win.digs.length} over ${books} counted book(s) (clues ${win.clues.join(", ")}); the marker, signed by the key holders, names its book ${win.bookId}`, attack.tx("winning dig", win.digs.at(-1)!.mined.receipt.transactionHash));
  const treasure = win.digs.at(-1)!.square;
  const pot = await publicValue(chain, sdk, "public decrypt of the pot after the win", (await roundHandles(chain, roundId)).pot);
  attack.check(pot.value === potAtStart.value + BigInt(books) * potShare, `the pot rose by exactly ${cusdt(potShare)} for each of the wallet's ${books} counted book(s): ${cusdt(potAtStart.value)} to ${cusdt(pot.value)}`);
  const [afterWin] = await openBalances(c, [await balanceHandle(c)]);
  const args = [win.bookId, win.digIndex, win.bookId, win.proof] as const;

  // Starving the settle [I2.1, I2.4]: free digs after the win, the treasure square among them.
  const free = await enter(chain, sdk, 0n, "buy a free book after the win");
  const later = [];
  for (const [i, square] of [treasure, treasure ^ 0xff, treasure ^ 0x01, treasure].entries()) later.push(await digBook(chain, sdk, free.bookId, square, `free dig ${i + 1} after the win`));
  const laterClues = await openPrivately(sdk, "open the free book's clues", later.map((dug) => dug.clue), scope.island);
  const laterMarkers = await openPublicly(sdk, "public decrypt of the later markers", later.map((dug) => dug.marker));
  const laterSigned = await keyHoldersSigned(chain, later.map((dug) => dug.marker), laterMarkers.values, laterMarkers.proof);
  attack.check(
    laterSigned.ok && laterMarkers.values.every((value) => value === BigInt(win.bookId)) && laterClues.every((clue) => Number(clue) === UNCOUNTED_CLUE),
    `four free digs after the win, two of them on the treasure square: every marker still names book ${win.bookId}, and the free book's clues are all ${UNCOUNTED_CLUE}`,
    laterSigned.detail,
  );
  const current = (await roundHandles(chain, roundId)).marker;
  attack.check(current.toLowerCase() === later.at(-1)!.marker.toLowerCase() && current.toLowerCase() !== win.digs.at(-1)!.marker.toLowerCase(), "the round's newest marker is no longer the one the winning proof was made for");
  const stillGood = await chain.call(stranger, island(chain, "settle", args));
  attack.check(!stillGood.reverted, "a stranger's settle with the first proof, made before those four digs, would still go through", stillGood.reverted ? stillGood.detail : "eth_call succeeded");

  // A late fee [I3.3].
  const late = await enter(chain, sdk, 5n * CUSDT_UNIT, "pay an exact fee after the win");
  const [afterLate] = await openBalances(c, [await balanceHandle(c)]);
  const potLate = await publicValue(chain, sdk, "public decrypt of the pot after the late fee", late.pot);
  attack.check(afterLate === afterWin && potLate.value === pot.value, `an exact fee paid after the winning dig came back in full: the wallet still holds ${cusdt(afterLate!)} and the pot is still ${cusdt(potLate.value)}`, attack.tx("late entry", late.mined.receipt.transactionHash));

  // Forged settles, from a stranger's address, by eth_call.
  const losing = win.digs[0]!;
  const losingBook = win.entries[0]!.bookId;
  attack.expectRevert("a settle with the winning proof and the next book's number", await chain.call(stranger, island(chain, "settle", [win.bookId, win.digIndex, win.bookId + 1, win.proof])), SIGNATURE_ERRORS);
  attack.expectRevert("a settle of the winning dig with a value of zero", await chain.call(stranger, island(chain, "settle", [win.bookId, win.digIndex, 0, win.proof])), ["NotWon"]);
  attack.expectRevert("a settle against a later marker with the first marker's proof", await chain.call(stranger, island(chain, "settle", [free.bookId, 0, win.bookId, win.proof])), SIGNATURE_ERRORS);
  attack.expectRevert("a settle naming the free book as winner, with the later markers' own proof", await chain.call(stranger, island(chain, "settle", [free.bookId, 0, free.bookId, laterMarkers.proof])), SIGNATURE_ERRORS);
  if (win.digs.length > 1) attack.expectRevert("a settle against the wallet's first, losing dig with the winning proof", await chain.call(stranger, island(chain, "settle", [losingBook, losing.index, win.bookId, win.proof])), SIGNATURE_ERRORS);
  attack.expectRevert("a settle for a dig the book never made", await chain.call(stranger, island(chain, "settle", [late.bookId, 0, win.bookId, win.proof])), ["NoSuchDig"]);
  attack.expectRevert("a settle for a book that does not exist", await chain.call(stranger, island(chain, "settle", [0, 0, win.bookId, win.proof])), ["UnknownBook"]);
  if (roundId > 1n) {
    const old = await roundOf(chain, roundId - 1n);
    attack.expectRevert(`a settle through book ${old.winningBook} of the round before`, await chain.call(stranger, island(chain, "settle", [old.winningBook, 0, win.bookId, win.proof])), ["RoundNotOpen"]);
  }
  attack.expectRevert("a settle given 3,500,000 gas, enough to reach the payment and too little to make it", await chain.call(stranger, island(chain, "settle", args, 3_500_000n)), ["PayoutOutOfGas"]);

  // The settle, sent by the winner with the first proof.
  const settled = await chain.send("settle", island(chain, "settle", args));
  const won = chain.events(settled.receipt, scope.island, chain.islandAbi, "RoundWon")[0];
  attack.check(
    won !== undefined && won.roundId === roundId && Number(won.winningBook) === win.bookId && isAddressEqual(won.winner as `0x${string}`, wallet.address) && won.payoutDeferred === false,
    `settle closed round ${roundId} for book ${win.bookId} and paid at once`,
    attack.tx("settle", settled.receipt.transactionHash),
  );
  const paid = chain.events(settled.receipt, scope.cusdt, cusdtAbi, "ConfidentialTransfer").filter((log) => isAddressEqual(log.from as `0x${string}`, scope.island));
  attack.check(paid.length === 1 && isAddressEqual(paid[0]!.to as `0x${string}`, wallet.address), "cUSDT moved out of the island exactly once in the settle, to the winner");
  await chain.headAtLeast(settled.receipt.blockNumber + 1n);
  const [afterSettle] = await openBalances(c, [await balanceHandle(c)]);
  attack.check(afterSettle! - afterLate! === pot.value, `the winner's decrypted balance rose by exactly the pot: ${cusdt(afterLate!)} to ${cusdt(afterSettle!)}, the pot was ${cusdt(pot.value)}`);

  const next = await readIsland<bigint>(chain, "openRoundId", [], settled.receipt.blockNumber);
  const nextPot = await publicValue(chain, sdk, "public decrypt of the next pot", (await roundHandles(chain, next, settled.receipt.blockNumber)).pot);
  attack.check(next === roundId + 1n && nextPot.value >= BigInt(books) * nextShare && nextPot.value % nextShare === 0n, `round ${next} opened in the settle with ${cusdt(nextPot.value)} in its pot: a tenth of each counted fee of round ${roundId}, the wallet's ${books} among them`);
  const at = settled.receipt.blockNumber;
  attack.expectRevert("a second settle of the same round", await chain.call(stranger, island(chain, "settle", args), at), ["RoundNotOpen"]);
  attack.expectRevert("a claim of a payout that was never deferred", await chain.call(stranger, island(chain, "claimPayout", [roundId]), at), ["NoPayoutPending"]);
  attack.expectRevert("a reveal request right after the settle", await chain.call(stranger, island(chain, "requestReveal", [roundId]), at), ["RevealTooEarly"]);
  attack.expectRevert("the winner digging the closed round with a leftover book", await chain.call(wallet.address, island(chain, "dig", [late.bookId, free.pot, "0x01"]), at), ["RoundNotOpen"]);

  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
