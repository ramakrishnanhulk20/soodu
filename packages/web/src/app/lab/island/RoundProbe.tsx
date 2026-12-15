"use client";

import { useEffect, useMemo, useState } from "react";
import { timings } from "@/lib/game/timing";
import { type RoundBook, useRoundActions } from "@/lib/game/useRoundActions";
import { type RoundCheckView, useRoundCheck } from "@/lib/game/useRoundCheck";

declare global {
  interface Window {
    __sooduRound?: unknown;
  }
}

const buttonClass =
  "rounded border border-mauve px-4 py-2 text-[15px] font-semibold text-cream transition-colors duration-150 hover:bg-dusk-2 disabled:cursor-not-allowed disabled:opacity-40";

function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : typeof v === "function" ? undefined : v)));
}

type Checked = RoundCheckView & { check: NonNullable<RoundCheckView["check"]> };

/** The reveal and publish presses for a round that has been checked: useRoundActions needs the round as read. */
function RoundPresses({ run }: { run: Checked }) {
  const { check, again } = run;
  const books = useMemo<RoundBook[]>(() => check.books.map((book) => ({ bookId: book.bookId, player: book.player, published: book.published })), [check.books]);
  const actions = useRoundActions(check.chain, books, again);

  useEffect(() => {
    window.__sooduRound = { check: plain(check), steps: run.steps, checking: run.checking, error: run.error, actions: plain(actions), timings: timings() };
  });

  return (
    <>
      <p id="round-line" className="mt-4 font-mono text-[14px]">
        round {check.chain.roundId.toString()} stage {check.chain.stage} | actions {actions.phase} | {actions.step ?? "no step"} |{" "}
        {actions.error === null ? "no error" : `${actions.error.code}: ${actions.error.message}`}
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" className={buttonClass} disabled={!actions.canReveal} onClick={actions.reveal}>
          Reveal the treasure
        </button>
        {actions.canPublish.map((bookId) => (
          <button key={bookId} type="button" className={buttonClass} onClick={() => actions.publish(bookId)}>
            Publish book {bookId}
          </button>
        ))}
        <button type="button" className={buttonClass} onClick={actions.retry}>
          Retry the round action
        </button>
      </div>
    </>
  );
}

/** A working page for the round check and its two actions: the check runs only when asked, and the result is printed as it is. */
export function RoundProbe() {
  const [typed, setTyped] = useState("");
  const [roundId, setRoundId] = useState<bigint | null>(null);
  const run = useRoundCheck(roundId);

  return (
    <section className="px-[6vw] pb-24 text-cream">
      <h2 className="face-display text-[22px]">Round check probe</h2>
      <p className="mt-3 max-w-[60ch] text-[15px] text-mauve">One relayer request for a round not yet checked on this page. Reveal and publish send real transactions.</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input
          aria-label="Round to check"
          className="w-28 rounded border border-mauve bg-transparent px-3 py-2 font-mono text-[15px]"
          inputMode="numeric"
          placeholder="round"
          value={typed}
          onChange={(event) => setTyped(event.target.value.trim())}
        />
        <button type="button" className={buttonClass} disabled={!/^[1-9][0-9]{0,8}$/.test(typed)} onClick={() => setRoundId(BigInt(typed))}>
          Check this round
        </button>
        <button type="button" className={buttonClass} disabled={roundId === null || run.checking} onClick={run.again}>
          Check it again
        </button>
      </div>
      <p id="round-check-line" className="mt-4 font-mono text-[14px]">
        {roundId === null ? "no round asked" : `round ${roundId.toString()}`} | {run.checking ? "checking" : "idle"} | steps {run.steps.join(", ") || "none"} |{" "}
        {run.error === null ? "no error" : `${run.error.code}: ${run.error.message}`}
      </p>
      {run.check !== null && <RoundPresses run={run as Checked} />}
      <pre id="round-view" className="mt-8 overflow-x-auto whitespace-pre-wrap font-mono text-[13px] leading-[1.5] text-mauve">
        {run.check === null ? "" : JSON.stringify(plain({ ...run.check, log: undefined }), null, 2)}
      </pre>
    </section>
  );
}
