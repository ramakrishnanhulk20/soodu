// The shared island as the attack scripts see it: reads of rounds and books, the two moves a player makes
// (buy a book through cUSDT, dig), and the greedy solver's way to a win. Everything goes through the scope
// guard in chain.ts, so a send can only reach the island or the one cUSDT call a player makes.
import { type Address, type Hex, toHex } from "viem";
import { type Chain, type Mined, cusdtAbi } from "./chain.js";
import { HIT, SHOVELS, narrow, pickSquare } from "./hunt.js";
import { type Sdk, encrypt, keyHoldersSigned, openPrivately, openPublicly } from "./zama.js";

export const ISLAND_STAGE = ["None", "Open", "Won", "RevealRequested", "Revealed"] as const;
export const UNCOUNTED_CLUE = 7;
export const ZERO_HANDLE = toHex(0, { size: 32 });
export const CUSDT_UNIT = 1_000_000n;

export type RoundState = {
  stage: (typeof ISLAND_STAGE)[number];
  winner: Address;
  winningBook: number;
  books: number;
  openBlock: bigint;
  settleBlock: bigint;
  payoutPending: boolean;
  clearTreasure: number;
};
export type RoundHandles = { treasure: Hex; marker: Hex; pot: Hex };
export type BookState = { player: Address; roundId: bigint; digs: number; published: boolean };
export type BookHandles = { counted: Hex; squares: Hex[]; clues: Hex[]; markers: Hex[] };

/** A call or a send to the island, in the shape chain.call and chain.send take. */
export function island(chain: Chain, functionName: string, args: readonly unknown[] = [], gas?: bigint) {
  return { address: chain.scope.island, abi: chain.islandAbi, functionName, args, gas };
}

export function readIsland<T>(chain: Chain, functionName: string, args: readonly unknown[] = [], block?: bigint): Promise<T> {
  return chain.read<T>(chain.scope.island, chain.islandAbi, functionName, args, block);
}

export async function roundOf(chain: Chain, roundId: bigint, block?: bigint): Promise<RoundState> {
  const [stage, winner, winningBook, books, openBlock, settleBlock, payoutPending, clearTreasure] = await readIsland<
    [number, Address, number, number, bigint, bigint, boolean, number]
  >(chain, "roundOf", [roundId], block);
  return { stage: ISLAND_STAGE[stage] ?? "None", winner, winningBook: Number(winningBook), books: Number(books), openBlock, settleBlock, payoutPending, clearTreasure: Number(clearTreasure) };
}

export async function roundHandles(chain: Chain, roundId: bigint, block?: bigint): Promise<RoundHandles> {
  const [treasure, marker, pot] = await readIsland<[Hex, Hex, Hex]>(chain, "roundHandlesOf", [roundId], block);
  return { treasure, marker, pot };
}

export async function bookOf(chain: Chain, bookId: number, block?: bigint): Promise<BookState> {
  const [player, roundId, digs, published] = await readIsland<[Address, bigint, number, boolean]>(chain, "bookOf", [bookId], block);
  return { player, roundId, digs: Number(digs), published };
}

export async function bookHandles(chain: Chain, bookId: number, block?: bigint): Promise<BookHandles> {
  const [counted, squares, clues, markers] = await readIsland<[Hex, Hex[], Hex[], Hex[]]>(chain, "bookHandlesOf", [bookId], block);
  const digs = (await bookOf(chain, bookId, block)).digs;
  return { counted, squares: squares.slice(0, digs), clues: clues.slice(0, digs), markers: markers.slice(0, digs) };
}

export type Entry = { bookId: number; roundId: bigint; pot: Hex; mined: Mined; fee: string };

/**
 * Buys a book with `amount` base units. Zero is sent as a bare zero handle with no proof when the live
 * token takes it, which needs no relayer request; any other amount is a fresh encrypted input.
 */
export async function enter(chain: Chain, sdk: Sdk, amount: bigint, step: string): Promise<Entry> {
  const { scope, wallet } = chain;
  let handle: Hex = ZERO_HANDLE;
  let proof: Hex = "0x";
  let fee = "nothing (zero handle, empty proof, no relayer request)";
  const bare = amount === 0n ? await chain.call(wallet.address, { address: scope.cusdt, abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [scope.island, ZERO_HANDLE, "0x", "0x"] }) : undefined;
  if (bare === undefined || bare.reverted) {
    const input = await encrypt(sdk, [{ type: "euint64", value: amount }], scope.cusdt, wallet.address);
    handle = input.handles[0]!;
    proof = input.proof;
    fee = `${Number(amount) / 1e6} cUSDT, encrypted`;
  }
  const mined = await chain.send(step, { address: scope.cusdt, abi: cusdtAbi, functionName: "confidentialTransferAndCall", args: [scope.island, handle, proof, "0x"] });
  const bought = chain.events(mined.receipt, scope.island, chain.islandAbi, "BookBought");
  if (bought.length !== 1) throw new Error(`${step} emitted ${bought.length} BookBought events`);
  await chain.headAtLeast(mined.receipt.blockNumber + 1n);
  return { bookId: Number(bought[0]!.bookId), roundId: bought[0]!.roundId as bigint, pot: bought[0]!.pot as Hex, mined, fee };
}

export type Dug = { index: number; square: number; clue: Hex; marker: Hex; mined: Mined };

/** One dig with the wallet's own book: a fresh encryption of `square`. */
export async function digBook(chain: Chain, sdk: Sdk, bookId: number, square: number, step: string): Promise<Dug> {
  const input = await encrypt(sdk, [{ type: "euint8", value: BigInt(square) }], chain.scope.island, chain.wallet.address);
  const mined = await chain.send(step, island(chain, "dig", [bookId, input.handles[0]!, input.proof]));
  const dug = chain.events(mined.receipt, chain.scope.island, chain.islandAbi, "Dug");
  if (dug.length !== 1) throw new Error(`${step} emitted ${dug.length} Dug events`);
  await chain.headAtLeast(mined.receipt.blockNumber + 1n);
  return { index: Number(dug[0]!.digIndex), square, clue: dug[0]!.clue as Hex, marker: dug[0]!.marker as Hex, mined };
}

/** A public value, used only after Zama's verifier confirms on chain that the key holders signed it. */
export async function publicValue(chain: Chain, sdk: Sdk, label: string, handle: Hex): Promise<{ value: bigint; proof: Hex }> {
  const opened = await openPublicly(sdk, label, [handle]);
  const signed = await keyHoldersSigned(chain, [handle], opened.values, opened.proof);
  if (!signed.ok) throw new Error(`${label}: ${signed.detail}`);
  return { value: opened.values[0]!, proof: opened.proof };
}

export type Win = { bookId: number; digIndex: number; proof: Hex; digs: Dug[]; clues: number[]; entries: Entry[] };

/** Buys counted books and digs with the greedy solver until the treasure is found. */
export async function solveRound(chain: Chain, sdk: Sdk, maxBooks = 3): Promise<Win> {
  let candidates = Array.from({ length: 256 }, (_, square) => square);
  const entries: Entry[] = [];
  const digs: Dug[] = [];
  const clues: number[] = [];
  for (let n = 1; n <= maxBooks; n++) {
    const entry = await enter(chain, sdk, 5n * CUSDT_UNIT, `buy counted book ${n}`);
    entries.push(entry);
    for (let i = 0; i < SHOVELS; i++) {
      const square = pickSquare(candidates);
      const dug = await digBook(chain, sdk, entry.bookId, square, `dig ${i + 1} of book ${entry.bookId}`);
      const [clue] = await openPrivately(sdk, `open clue ${i + 1}`, [dug.clue], chain.scope.island);
      digs.push(dug);
      clues.push(Number(clue));
      if (Number(clue) === UNCOUNTED_CLUE) throw new Error(`book ${entry.bookId} was not counted`);
      if (Number(clue) === HIT) {
        const marker = await publicValue(chain, sdk, "public decrypt of the winning marker", dug.marker);
        if (marker.value !== BigInt(entry.bookId)) throw new Error(`the marker reads ${marker.value} after book ${entry.bookId} hit: another book won first`);
        return { bookId: entry.bookId, digIndex: dug.index, proof: marker.proof, digs, clues, entries };
      }
      candidates = narrow(candidates, square, Number(clue));
    }
  }
  throw new Error(`the treasure was not found within ${maxBooks} books`);
}
