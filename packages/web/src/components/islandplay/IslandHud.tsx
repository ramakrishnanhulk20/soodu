"use client";

import Link from "next/link";
import { type RefObject, useEffect, useRef } from "react";
import { Mark } from "@/components/hero/Mark";
import { ChainToggle, type ChainChoice } from "@/components/play/ChainToggle";
import { Spinner } from "@/components/play/Icons";
import { easeOutExpo } from "@/lib/ease";
import { SHOVELS } from "@/lib/game/island";
import type { IslandBookView, IslandView } from "@/lib/game/islandMachine";
import { formatCusdt } from "@/lib/game/machine";

const AMOUNT_COUNT_MS = 900;
const BASE_UNITS = 1_000_000;
const FIELD_ROWS = 5;

/**
 * A cUSDT amount that counts to its new value. A pot moves in halves, so the count shows one decimal on the way and
 * lands on the exact figure. `from` is where the first count starts: null means the first value simply appears.
 */
export function useAmountCount(target: bigint | null, reduced: boolean, node: RefObject<HTMLElement | null>, from: number | null = null) {
  const shown = useRef<number | null>(from);
  useEffect(() => {
    const element = node.current;
    if (!element || target === null) return;
    const to = Number(target);
    const start = shown.current;
    if (reduced || start === null || start === to) {
      shown.current = to;
      element.textContent = formatCusdt(target);
      return;
    }
    const began = performance.now();
    let frame = 0;
    const tick = () => {
      const progress = Math.min(1, (performance.now() - began) / AMOUNT_COUNT_MS);
      const now = start + (to - start) * easeOutExpo(progress);
      shown.current = now;
      element.textContent = progress < 1 ? (now / BASE_UNITS).toFixed(1) : formatCusdt(target);
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [target, reduced, node]);
}

/** The pot as words, only when the browser has checked Zama's signatures on it (j13 rule 11). */
export function potWords(round: IslandView["round"]): string | null {
  const pot = round?.pot ?? null;
  return pot !== null && pot.verified ? `${formatCusdt(pot.value)} cUSDT` : null;
}

export function IslandTopLeft({ island, toggle, choice, onChoice }: { island: IslandView; toggle: boolean; choice: ChainChoice; onChoice: (next: ChainChoice) => void }) {
  const round = island.round;
  const pot = potWords(round);
  return (
    <div className="pl-topleft">
      <Link className="pl-panel pl-brand" href="/" aria-label="Soodu home">
        <Mark size={22} />
        <span className="pl-brand-word face-display">Soodu</span>
      </Link>
      {round !== null && <p className="pl-panel pl-chip il-round-chip">{pot === null ? `Round #${round.id}` : `Round #${round.id} · pot ${pot}`}</p>}
      {toggle && (
        <div className="pl-chain-slot">
          <ChainToggle value={choice} onChange={onChoice} where="top" />
        </div>
      )}
    </div>
  );
}

function Dots({ digs }: { digs: number }) {
  return (
    <span className="il-dots" role="img" aria-label={`${digs} of ${SHOVELS} digs made`}>
      {Array.from({ length: SHOVELS }, (_, at) => (
        <span key={at} className="il-dot" data-used={at < digs ? "yes" : "no"} />
      ))}
    </span>
  );
}

function lastLine(last: NonNullable<IslandView["last"]>): string {
  const who = last.mine ? "you" : `book ${last.winningBook}`;
  if (last.payoutPending) return `Round ${last.roundId}: ${who} found it. The pot is waiting to be claimed.`;
  if (last.pot !== null && last.pot.verified) return `Round ${last.roundId}: ${who} took ${formatCusdt(last.pot.value)} cUSDT.`;
  return `Round ${last.roundId}: ${who} found it.`;
}

/**
 * All that is public about the open round: its pot, who bought books and how many digs each has made (j13 rule 10).
 * Squares, clues and whether a book was counted stay sealed, so none of them is here.
 */
export function PotPanel({ island, reduced, roundHref }: { island: IslandView; reduced: boolean; roundHref: (roundId: bigint) => string }) {
  const number = useRef<HTMLSpanElement>(null);
  const round = island.round;
  const pot = round?.pot ?? null;
  const checked = pot !== null && pot.verified;
  useAmountCount(checked ? pot.value : null, reduced, number);
  const last = island.last;
  if (round === null && last === null) return null;
  const field = [...island.field].sort((a, b) => Number(b.mine) - Number(a.mine) || a.bookId - b.bookId);
  const rows = field.slice(0, FIELD_ROWS);

  return (
    <aside className="pl-panel il-pot" aria-label="The pot and who is digging">
      {round !== null && (
        <>
          <p className="il-label">{`The pot · round #${round.id}`}</p>
          {checked ? (
            <p className="il-pot-amount">
              <span ref={number} className="face-display il-pot-number">
                {formatCusdt(pot.value)}
              </span>
              <span className="il-pot-unit">cUSDT</span>
            </p>
          ) : (
            <p className="il-pot-wait">
              {pot === null && <Spinner size={14} />}
              {pot === null ? "Opening the pot" : "The pot could not be checked just now"}
            </p>
          )}
          {checked && <p className="il-note">Opened by Zama, checked in your browser</p>}
          {checked && round.sponsored > 0n && <p className="il-note">{`${formatCusdt(round.sponsored)} cUSDT of it came as public deposits`}</p>}
          <p className="il-label il-field-label">{field.length === 1 ? "1 book in this round" : `${field.length} books in this round`}</p>
          {field.length === 0 ? (
            <p className="il-note">Nobody has bought a book yet.</p>
          ) : (
            <ul className="il-field">
              {rows.map((entry) => (
                // The panel is too narrow for an address beside the dots, so a pointer finds it in the row's title.
                <li key={entry.bookId} className="il-field-row" data-mine={entry.mine ? "yes" : "no"} title={entry.mine ? undefined : `Bought by ${entry.player}`}>
                  <span>{entry.mine ? `Book ${entry.bookId} · you` : `Book ${entry.bookId}`}</span>
                  <Dots digs={entry.digs} />
                </li>
              ))}
            </ul>
          )}
          {field.length > rows.length && <p className="il-note">{`and ${field.length - rows.length} more`}</p>}
        </>
      )}
      {last !== null && (
        <p className="il-last">
          {`${lastLine(last)} `}
          <Link href={roundHref(last.roundId)}>{`Check round ${last.roundId}`}</Link>
        </p>
      )}
    </aside>
  );
}

/**
 * Which book the rack is showing and where it stands, for the line under the rack. A book is "bought" until the
 * check that its fee reached the pot has passed, and only then "in the pot" (j13 rule 9).
 */
export function bookWords(book: IslandBookView): string {
  const left = book.shovelsLeft === 1 ? "1 shovel left" : `${book.shovelsLeft} shovels left`;
  if (book.counted === false) return `Book #${book.bookId} · not counted · nothing spent`;
  return `Book #${book.bookId} · ${book.counted === null ? "bought" : "in the pot"} · ${left}`;
}
