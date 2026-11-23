import type { CheckStep, HuntChain, HuntCheck } from "@/lib/game/reveal";

export type RunFailure = "unknown" | "relayer" | "network";

/** Everything the screen knows about one check, whether it is live or a saved one played back. */
export interface CheckRun {
  /** The hunt the visitor asked for. Null when the input was not a hunt number. */
  huntId: bigint | null;
  /** First the display read, then the finished check's own read. */
  chain: HuntChain | null;
  /** Set when the check has finished. */
  check: HuntCheck | null;
  /** Milliseconds from the start of the run to each step, set the moment the step really finishes. */
  at: Partial<Record<CheckStep, number>>;
  failure: RunFailure | null;
  /** True once the run has ended, with a check or with a failure. */
  over: boolean;
  /** Only a live run shows its times. A saved check played back never does. */
  measured: boolean;
}

export function freshRun(huntId: bigint | null, measured: boolean): CheckRun {
  return { huntId, chain: null, check: null, at: {}, failure: null, over: false, measured };
}

export function unknownRun(huntId: bigint | null, measured: boolean): CheckRun {
  return { ...freshRun(huntId, measured), failure: "unknown", over: true };
}

export const IDLE_RUN: CheckRun = freshRun(null, false);
