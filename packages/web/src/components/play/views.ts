import type { GameView } from "@/lib/game/machine";

/** One saved view from a real hunt, with the time in milliseconds it arrived. */
export interface RecordedView {
  t: number;
  view: GameView;
}

type Raw = {
  t: number;
  phase: GameView["phase"];
  status: string | null;
  error: GameView["error"];
  player: GameView["player"];
  isGuest: boolean;
  hasPermit: boolean;
  balance: string | null;
  hunt: (Omit<NonNullable<GameView["hunt"]>, "id" | "deadlineBlock"> & { id: string; deadlineBlock: string }) | null;
  result: { huntId: string; paid: boolean; prize: string; payout: string | null } | null;
  pendingClaims: string[];
  timings: GameView["timings"];
};

/** Turns the saved file back into views. The file holds big numbers as strings, so they come back as bigints. */
export function parseRecording(raw: unknown): RecordedView[] {
  return (raw as Raw[]).map((item) => ({
    t: item.t,
    view: {
      phase: item.phase,
      status: item.status,
      error: item.error,
      player: item.player,
      isGuest: item.isGuest,
      hasPermit: item.hasPermit,
      balance: item.balance === null ? null : BigInt(item.balance),
      hunt: item.hunt === null ? null : { ...item.hunt, id: BigInt(item.hunt.id), deadlineBlock: BigInt(item.hunt.deadlineBlock) },
      result:
        item.result === null
          ? null
          : { huntId: BigInt(item.result.huntId), paid: item.result.paid, prize: BigInt(item.result.prize), payout: item.result.payout === null ? null : BigInt(item.result.payout) },
      pendingClaims: item.pendingClaims.map((id) => BigInt(id)),
      timings: item.timings,
    },
  }));
}
