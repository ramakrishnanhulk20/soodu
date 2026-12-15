"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckIsland } from "@/components/check/CheckIsland";
import { HuntPicker } from "@/components/check/HuntPicker";
import { Ledger } from "@/components/check/Ledger";
import { ETHERSCAN } from "@/components/check/model";
import { useCheckStage } from "@/components/check/stage";
import { Mark } from "@/components/hero/Mark";
import { address as ISLAND_ADDRESS } from "@/data/abi/SharedIsland";
import { DISCLAIMER } from "@/lib/disclaimer";
import { parseRoundId } from "@/lib/game/island";
import { BLANK_ROUND_VIEW, type RoundRun, buildRoundPlan, describeRound, roundLedgerOf, roundPlanKindOf } from "./model";
import "@/components/hero/hero-layout.css";
import "@/components/play/textOnMainThread";
import "@/components/check/check.css";

// Larger than any round count: a number is judged by its shape here, and the chain says whether the round exists.
const ANY_COUNT = 2n ** 256n - 1n;

/** A round number as the address or the picker gives it, or null. */
export function askedRound(input: string | null): bigint | null {
  return parseRoundId(input, ANY_COUNT);
}

interface RoundScreenProps {
  run: RoundRun;
  /** The round number in the page's address. */
  idParam: string | null;
  /** The visitor chose another round. */
  onAsk: (roundId: bigint) => void;
  onRetry: () => void;
  /** Where the island is played. */
  playHref: string;
  /** No round in the address: asks for a number instead of saying there is no such round. */
  blank?: boolean;
  /** The reveal and publish panels, drawn under the ledger's steps. */
  actions?: ReactNode;
}

function Foot({ playHref }: { playHref: string }) {
  return (
    <>
      <nav className="ck-foot" aria-label="More about this check">
        <Link className="ck-foot-link" href="/#how" prefetch={false}>
          How the check works
        </Link>
        <Link className="ck-foot-link" href={playHref} prefetch={false}>
          Play the island
        </Link>
        <Link className="ck-foot-link" href="/hunt" prefetch={false}>
          Check a solo hunt
        </Link>
        <a className="ck-foot-link" href={`${ETHERSCAN}/address/${ISLAND_ADDRESS}`} target="_blank" rel="noopener noreferrer">
          Contract on Etherscan
        </a>
        <Link className="btn btn-small ck-play-foot" href={playHref} prefetch={false}>
          Play
        </Link>
      </nav>
      <p className="ck-fine">{DISCLAIMER}</p>
    </>
  );
}

/** The check of one round of the shared island: the hunt check's own frame, with a round in it. */
export function RoundScreen({ run: given, idParam, onAsk, onRetry, playHref, blank = false, actions }: RoundScreenProps) {
  const [refused, setRefused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRefused(false);
  }, [idParam]);

  const run = useMemo<RoundRun>(() => (refused ? { roundId: null, check: null, checking: false, steps: [], at: {}, failure: "unknown-round" } : given), [refused, given]);
  const asking = blank && !refused;

  const kind = roundPlanKindOf(run);
  const check = run.check;
  // A newly published book adds digs to the same round, so the island plays the round again with them.
  const publishedBooks = check === null ? "" : check.books.filter((book) => book.published).map((book) => book.bookId).join(",");
  const planKey = kind === null || check === null ? null : `${kind}:${check.chain.roundId}:${publishedBooks}`;
  const plan = useMemo(() => (kind === null || check === null ? null : buildRoundPlan(check, kind)), [planKey]);
  const { reduced, layout, bus, clock, landed, ended, replay } = useCheckStage(plan);
  const view = useMemo(() => (asking ? BLANK_ROUND_VIEW : roundLedgerOf(run, landed)), [asking, run, landed]);

  useEffect(() => {
    if (view.unknown || asking) inputRef.current?.focus();
  }, [view.unknown, asking, idParam, refused]);

  const ask = useCallback(
    (roundId: bigint) => {
      setRefused(false);
      if (roundId.toString() === idParam) onRetry();
      else onAsk(roundId);
    },
    [idParam, onAsk, onRetry],
  );
  const eyebrow = run.roundId === null ? "ROUND · SEPOLIA" : `ROUND #${run.roundId} · SEPOLIA`;

  return (
    <main className="ck-root">
      <header className="ck-topbar">
        <div className="ck-topleft">
          <Link className="ck-panel ck-brand" href="/" aria-label="Soodu home">
            <Mark size={22} />
            <span className="ck-brand-word face-display">Soodu</span>
          </Link>
          <HuntPicker current={idParam} parse={askedRound} onAsk={ask} onRefuse={() => setRefused(true)} inputRef={inputRef} noun="Round" />
        </div>
        <Link className="btn btn-small ck-play-top" href={playHref} prefetch={false}>
          Play
        </Link>
      </header>

      {clock !== null && layout !== null ? (
        <CheckIsland bus={bus} clock={clock} layout={layout} reduced={reduced === true} label={describeRound(run)} signal={plan} ended={ended} onReplay={replay} />
      ) : (
        <div className="ck-island">
          <div className="ck-stage" aria-hidden />
        </div>
      )}

      <section className="ck-ledger" aria-label="The check, step by step">
        <Ledger view={view} huntId={null} reduced={reduced === true} onRetry={onRetry} actions={actions} eyebrow={eyebrow} foot={<Foot playHref={playHref} />} />
      </section>
    </main>
  );
}
