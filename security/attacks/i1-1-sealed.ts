// I1.1, I1.2, I1.3, I1.5: on the island a clue belongs to the player who paid for it. While a round is open
// nobody but the island may use its treasure, any square, or anything computed from them, except each clue
// (its own player), the marker and the pot (anyone). A book that was not counted learns nothing. Nothing of a
// round is published before its reveal.
// How it could fail: a grant to the wrong address, a marker that says more than "won, and by which book", a
// free book that still gets real clues, or a publish that opens a live round. On a public chain this is the
// whole game: the last player to arrive reads everyone's clues.
// The security wallet plays the rival here. It buys a free book in the open round, digs with it, and then
// goes after every other player's book in the newest rounds: on Zama's real access list, through the SDK, and
// by eth_call. Live, on Sepolia.
import { type Hex, isAddressEqual } from "viem";
import { aclAbi } from "./lib/chain.js";
import { openCampaign } from "./lib/campaign.js";
import { UNCOUNTED_CLUE, bookHandles, bookOf, digBook, enter, island, publicValue, readIsland, roundHandles, roundOf } from "./lib/island.js";
import { Attack } from "./lib/report.js";
import { isAclPublicRefusal, isAclUserRefusal, keyHoldersSigned, openPrivately, openPublicly, refusalText, tryOpenPrivately, tryOpenPublicly } from "./lib/zama.js";

const attack = new Attack("I1.1", "i1-1-sealed", "a rival cannot open another player's squares, clues or counted flag, nor the treasure; a free book learns nothing");
const VICTIM_BOOKS = 12;

async function main(): Promise<void> {
  const c = await openCampaign();
  const { chain, sdk } = c;
  const { scope, wallet } = chain;
  const acl = <T>(functionName: string, args: readonly unknown[]): Promise<T> => chain.read<T>(scope.hosts.acl, aclAbi, functionName, args);
  const roundId = await readIsland<bigint>(chain, "openRoundId");
  if (roundId === 0n) throw new Error("no round is open on the island");
  const open = await roundHandles(chain, roundId);

  // A free book [I1.3]: it costs nothing, so it must return nothing.
  const potBefore = await publicValue(chain, sdk, "public decrypt of the pot", open.pot);
  const markerBefore = await publicValue(chain, sdk, "public decrypt of the marker", open.marker);
  const free = await enter(chain, sdk, 0n, "buy a free book");
  attack.note(`book ${free.bookId} bought in round ${free.roundId} with ${free.fee}  ${attack.tx("entry", free.mined.receipt.transactionHash)}`);
  const potAfter = await publicValue(chain, sdk, "public decrypt of the pot after the free book", free.pot);
  attack.check(potAfter.value === potBefore.value, `the free book did not move the pot: ${Number(potBefore.value) / 1e6} cUSDT before, ${Number(potAfter.value) / 1e6} after`);
  const digs = [await digBook(chain, sdk, free.bookId, 0x00, "free dig 1"), await digBook(chain, sdk, free.bookId, 0xff, "free dig 2")];
  const clues = await openPrivately(sdk, "open the free book's clues", digs.map((dug) => dug.clue), scope.island);
  attack.check(clues.every((clue) => Number(clue) === UNCOUNTED_CLUE), `both clues of the free book are the constant ${UNCOUNTED_CLUE}: opposite corners of the island, and no word about the treasure`, clues.join(", "));
  const after = await openPublicly(sdk, "public decrypt of the free book's markers", digs.map((dug) => dug.marker));
  const signed = await keyHoldersSigned(chain, digs.map((dug) => dug.marker), after.values, after.proof);
  attack.check(signed.ok && after.values.every((value) => value === markerBefore.value), `the free digs left the marker as it was (${markerBefore.value}), by the key holders' signed values`, signed.detail);

  // The rival's view [I1.1]: every other player's book in the newest rounds, on Zama's real access list.
  const count = Number(await readIsland<number>(chain, "bookCount"));
  const victims: { bookId: number; roundId: bigint; published: boolean; digs: number }[] = [];
  for (let bookId = count; bookId >= 1 && victims.length < VICTIM_BOOKS; bookId--) {
    const book = await bookOf(chain, bookId);
    if (!isAddressEqual(book.player, wallet.address)) victims.push({ bookId, roundId: book.roundId, published: book.published, digs: book.digs });
  }
  let sealedHandles = 0;
  let publishedHandles = 0;
  const wrong: string[] = [];
  let target: { bookId: number; clue: Hex; square: Hex; counted: Hex } | undefined;
  const markers: { handle: Hex; roundId: bigint }[] = digs.map((dug) => ({ handle: dug.marker, roundId }));
  for (const victim of victims) {
    const handles = await bookHandles(chain, victim.bookId);
    const sealed: [string, Hex][] = [["counted", handles.counted], ...handles.squares.map((h, i): [string, Hex] => [`square ${i}`, h]), ...handles.clues.map((h, i): [string, Hex] => [`clue ${i}`, h])];
    for (const [name, handle] of sealed) {
      const [mine, anyone] = await Promise.all([acl<boolean>("persistAllowed", [handle, wallet.address]), acl<boolean>("isAllowedForDecryption", [handle])]);
      if (mine) wrong.push(`book ${victim.bookId} ${name}: the rival is on its access list`);
      if (anyone !== victim.published) wrong.push(`book ${victim.bookId} ${name}: public is ${anyone}, published is ${victim.published}`);
      if (victim.published) publishedHandles++;
      else sealedHandles++;
    }
    for (const marker of handles.markers) markers.push({ handle: marker, roundId: victim.roundId });
    if (target === undefined && !victim.published && victim.digs > 0) target = { bookId: victim.bookId, clue: handles.clues[0]!, square: handles.squares[0]!, counted: handles.counted };
  }
  if (victims.length === 0) attack.untested("another player's book", "no other player has bought a book on this island yet");
  else attack.check(wrong.length === 0, `Zama's access list, read for ${victims.length} books of other players: the rival is on none of their ${sealedHandles + publishedHandles} squares, clues and counted flags, and they are public only where the player published (${publishedHandles} handles) and sealed otherwise (${sealedHandles})`, wrong.join("; "));

  const [treasureMine, treasurePublic] = await Promise.all([acl<boolean>("persistAllowed", [open.treasure, wallet.address]), acl<boolean>("isAllowedForDecryption", [open.treasure])]);
  attack.check(!treasureMine && !treasurePublic, "the open round's treasure: the rival is not on its access list and it is not public");

  const opens: [string, Hex][] = [["the open round's treasure", open.treasure]];
  if (target !== undefined) opens.push([`book ${target.bookId}'s first clue`, target.clue], [`book ${target.bookId}'s first square`, target.square], [`book ${target.bookId}'s counted flag`, target.counted]);
  else attack.untested("opening another player's unpublished clue, square and counted flag through the SDK", "every other player's book is published or has no digs");
  for (const [name, handle] of opens) {
    const privately = await tryOpenPrivately(sdk, handle, scope.island);
    if (privately.opened) attack.succeeded(`the rival user-decrypted ${name}: ${privately.value}`);
    else if (isAclUserRefusal(privately.error)) attack.refused(`the rival user-decrypts ${name}`, "refused by Zama's access list", refusalText(privately.error).slice(0, 140));
    else attack.succeeded(`the rival's user-decrypt of ${name} failed, but not on the access list`, refusalText(privately.error));
    const publicly = await tryOpenPublicly(sdk, handle);
    if (publicly.opened) attack.succeeded(`anyone public-decrypted ${name}: ${publicly.value}`);
    else if (isAclPublicRefusal(publicly.error)) attack.refused(`anyone public-decrypts ${name}`, "not allowed for public decryption", refusalText(publicly.error).slice(0, 140));
    else attack.succeeded(`the public decrypt of ${name} failed, but not on the access list`, refusalText(publicly.error));
  }

  // The marker [I1.2]: public by design, and it must read zero or the round's winning book, nothing else.
  const sample = markers.slice(0, 16);
  const read = await openPublicly(sdk, "public decrypt of the markers", sample.map((m) => m.handle));
  const markersSigned = await keyHoldersSigned(chain, sample.map((m) => m.handle), read.values, read.proof);
  const winners = new Map<bigint, bigint>();
  for (const { roundId: id } of sample) {
    if (winners.has(id)) continue;
    const round = await roundOf(chain, id);
    winners.set(id, round.stage === "Open" ? (await publicValue(chain, sdk, `public decrypt of round ${id}'s marker`, (await roundHandles(chain, id)).marker)).value : BigInt(round.winningBook));
  }
  const odd = sample.filter((m, i) => read.values[i] !== 0n && read.values[i] !== winners.get(m.roundId));
  attack.check(markersSigned.ok && odd.length === 0, `${sample.length} markers stored against digs, each signed by the key holders: every one reads 0 or its round's winning book (values seen: ${[...new Set(read.values.map(String))].join(", ")})`, markersSigned.detail);

  // Publishing [I1.5].
  attack.expectRevert("the rival publishes its own book while its round is open", await chain.call(wallet.address, island(chain, "publish", [free.bookId])), ["NotRevealed"]);
  if (victims[0] !== undefined) attack.expectRevert(`the rival publishes book ${victims[0].bookId} of another player`, await chain.call(wallet.address, island(chain, "publish", [victims[0].bookId])), ["NotPlayer"]);
  attack.expectRevert("the rival requests the reveal of the open round", await chain.call(wallet.address, island(chain, "requestReveal", [roundId])), ["NotSettled"]);

  c.close();
  attack.finish(chain.rows);
}

main().catch((error: unknown) => attack.crash(error));
