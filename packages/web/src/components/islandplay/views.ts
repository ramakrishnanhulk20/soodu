import { SHOVELS } from "@/lib/game/island";
import type { IslandView } from "@/lib/game/islandMachine";
import type { GamePhase } from "@/lib/game/machine";

/** What the screen draws from: the island's view, the watch's own trouble line, and the two facts it takes from the solo engine. */
export type ShownIsland = IslandView & { watchError: string | null };

/** One saved view from a real round, with the time in milliseconds it arrived. */
export interface RecordedIsland {
  t: number;
  solo: GamePhase;
  isGuest: boolean;
  view: ShownIsland;
}

type Raw = {
  t: number;
  solo: GamePhase;
  isGuest: boolean;
  view: Omit<ShownIsland, "balance" | "round" | "result" | "last" | "claims"> & {
    balance: string | null;
    round: {
      id: string;
      books: number;
      openBlock: string;
      pot: { value: string; verified: boolean } | null;
      /** Absent in views saved before a pot's public deposits were shown: those rounds had none. */
      sponsored?: string;
      found: { value: number; verified: boolean } | null;
    } | null;
    result: (Omit<NonNullable<IslandView["result"]>, "roundId" | "payout"> & { roundId: string; payout: string | null }) | null;
    last: (Omit<NonNullable<IslandView["last"]>, "roundId" | "pot"> & { roundId: string; pot: { value: string; verified: boolean } | null }) | null;
    claims: string[];
  };
};

/** A view as plain JSON for the saved file: big numbers as decimal strings, the buttons left out. */
export function plainIsland(view: ShownIsland): unknown {
  return JSON.parse(JSON.stringify(view, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : typeof value === "function" ? undefined : value)));
}

function amount(raw: { value: string; verified: boolean } | null): { value: bigint; verified: boolean } | null {
  return raw === null ? null : { value: BigInt(raw.value), verified: raw.verified };
}

/**
 * The file was saved before the engine listed a landed dig once (islandMachine's viewOf): for up to three seconds
 * per dig it held the same dig twice. The engine's rule is applied here, so the file stays as it was recorded.
 */
function listedOnce(books: ShownIsland["books"]): ShownIsland["books"] {
  return books.map((book) => {
    const digs = book.digs.filter((dig, at) => book.digs.findIndex((other) => other.index === dig.index) === at);
    return digs.length === book.digs.length ? book : { ...book, digs, shovelsLeft: SHOVELS - digs.length };
  });
}

/** Turns the saved file back into views. The file holds big numbers as strings, so they come back as bigints. */
export function parseIslandRecording(raw: unknown): RecordedIsland[] {
  return (raw as Raw[]).map((item) => {
    const { balance, round, result, last, claims, books, ...rest } = item.view;
    return {
      t: item.t,
      solo: item.solo,
      isGuest: item.isGuest,
      view: {
        ...rest,
        books: listedOnce(books),
        balance: balance === null ? null : BigInt(balance),
        round:
          round === null
            ? null
            : { ...round, id: BigInt(round.id), openBlock: BigInt(round.openBlock), pot: amount(round.pot), sponsored: BigInt(round.sponsored ?? "0") },
        result: result === null ? null : { ...result, roundId: BigInt(result.roundId), payout: result.payout === null ? null : BigInt(result.payout) },
        last: last === null ? null : { ...last, roundId: BigInt(last.roundId), pot: amount(last.pot) },
        claims: claims.map((id) => BigInt(id)),
      },
    };
  });
}
