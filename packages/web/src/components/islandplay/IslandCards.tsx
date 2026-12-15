"use client";

import Link from "next/link";
import { useRef } from "react";
import { type BannerContent, Eyebrow, Ghost, OtherWay, Primary, Ring } from "@/components/play/Cards";
import { LINK_EXISTING_CODE, SOLO_WAY } from "@/components/play/copy";
import { Spinner } from "@/components/play/Icons";
import { DISCLAIMER } from "@/lib/disclaimer";
import { ISLAND_ENTRY_FEE } from "@/lib/game/contracts";
import type { IslandView } from "@/lib/game/islandMachine";
import type { Game } from "@/lib/game/useGame";
import type { Island } from "@/lib/game/useIsland";
import { BOOK_RULE, BURIED_NOTE, BUY_STEPS, CLOSE_BODY, isBoughtNote, isBuying, PRICE_SPLIT, REVEAL_NOTE, soloIsSending, UNCOUNTED_BODY, WAITS } from "./copy";
import { potWords, useAmountCount } from "./IslandHud";

/** What the island's screen needs from the solo engine, which owns the sign-in and the wallet both games share. */
export type Seat = Pick<Game, "phase" | "isGuest" | "error" | "playAsGuest" | "signIn" | "signOut" | "retry">;

export type IslandCardKind = "entry" | "reading" | "buy" | "buying" | "bought" | "no-round" | "found";

/** Which card stands on the left, if any. Once the player holds a book the board is theirs and the card is gone. */
export function cardKindOf(island: IslandView, seat: Seat, boughtBook: number | null): IslandCardKind | null {
  // The island knows its player as soon as the wallet is there, often well before the solo engine has finished
  // loading its own hunts, so the way in is offered only while the island has no player.
  if (island.player === null) return seat.phase === "loading" || seat.phase === "signed-out" || seat.phase === "signing-in" ? "entry" : "reading";
  if (boughtBook !== null) return "bought";
  if (isBuying(island.status)) return "buying";
  // The buy says its book's number one step before the book is in the player's list: the checklist stays for it.
  if (island.books.length === 0 && island.phase === "busy" && isBoughtNote(island.status)) return "buying";
  if (island.result !== null) return null;
  if (island.phase === "loading") return "reading";
  if (island.books.length > 0) return null;
  if (island.phase === "no-round") return "no-round";
  if (island.phase === "won" || island.phase === "closing") return "found";
  return "buy";
}

/** Kinds that share one card keep it in place while its words change. */
export function cardKey(kind: IslandCardKind): string {
  return kind === "buying" || kind === "bought" ? "buying" : kind;
}

function roundLine(island: IslandView): string | null {
  const round = island.round;
  if (round === null) return null;
  const pot = potWords(round);
  const books = round.books === 1 ? "1 book" : `${round.books} books`;
  return pot === null ? `Round #${round.id} is open · ${books}` : `Round #${round.id} is open · pot ${pot} · ${books}`;
}

/** The engine's own line for what it is doing, with what that wait is and about how long it takes. */
function StatusNote({ island }: { island: IslandView }) {
  const status = island.status;
  if (status === null) return null;
  const sub = WAITS[status];
  return (
    <p className="pl-card-note il-card-status" aria-live="polite">
      {island.phase === "busy" && <Spinner size={14} />}
      <span>
        {status}
        {sub !== undefined && <span className="il-card-status-sub">{sub}</span>}
      </span>
    </p>
  );
}

function BuySteps({ status, boughtBook }: { status: string | null; boughtBook: number | null }) {
  if (boughtBook !== null) {
    return (
      <ul className="pl-steps" aria-live="polite">
        <li className="pl-step">
          <Ring state="done" />
          <span className="pl-step-text">{`Book #${boughtBook}: six shovels`}</span>
        </li>
      </ul>
    );
  }
  const active = isBoughtNote(status) ? BUY_STEPS.length : BUY_STEPS.findIndex((step) => step.status === status);
  return (
    <ul className="pl-steps" aria-live="polite">
      {BUY_STEPS.map((step, at) => {
        const state = at < active ? "done" : at === active ? "active" : "empty";
        return (
          <li key={step.status} className="pl-step" data-state={state}>
            <Ring state={state} />
            <span className="pl-step-text">
              {step.text}
              <span className="pl-step-time">{step.time}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The card on the left: the way in, the price of a book and its rule, and the waits of buying one. */
export function IslandCard({ kind, island, seat, boughtBook }: { kind: IslandCardKind; island: Island; seat: Seat; boughtBook: number | null }) {
  const round = island.round;
  const pot = potWords(round);

  if (kind === "entry") {
    const loading = seat.phase === "loading";
    const signingIn = seat.phase === "signing-in";
    const open = roundLine(island);
    return (
      <div className="pl-panel pl-card" data-card={seat.phase}>
        <Eyebrow>THE SHARED ISLAND IS LIVE ON SEPOLIA</Eyebrow>
        <h1 className="face-display pl-card-title pl-card-title-large">One island. One pot.</h1>
        <p className="pl-card-body">Everyone digs for the same hidden treasure. The first to find it takes the whole pot.</p>
        {open !== null && <p className="il-open-line">{open}</p>}
        <div className="pl-card-actions">
          <Primary onClick={seat.playAsGuest} disabled={loading || signingIn} spinner={loading || signingIn}>
            {signingIn ? "Making your wallet" : "Play as guest"}
          </Primary>
          <Ghost onClick={seat.signIn} disabled={loading || signingIn}>
            Sign in with Google or email
          </Ghost>
        </div>
        {loading && <p className="pl-card-note">Waking the island</p>}
        {seat.phase === "signed-out" && <p className="pl-card-small">Test cUSDT is free and we pay every fee. A guest wallet lives in this browser for 30 days.</p>}
        <OtherWay way={SOLO_WAY} />
        <p className="pl-card-small pl-card-fine">{DISCLAIMER}</p>
      </div>
    );
  }

  if (kind === "reading") {
    return (
      <div className="pl-panel pl-card" data-card="reading">
        <p className="pl-prize-wait il-reading">
          <Spinner size={14} />
          Reading the island
        </p>
      </div>
    );
  }

  if (kind === "buying" || kind === "bought") {
    return (
      <div className="pl-panel pl-card" data-card="starting">
        <BuySteps status={island.status} boughtBook={boughtBook} />
      </div>
    );
  }

  if (kind === "no-round") {
    return (
      <div className="pl-panel pl-card" data-card="no-round">
        <Eyebrow>THE SHARED ISLAND</Eyebrow>
        <h2 className="face-display pl-card-title pl-card-title-medium">No round is open.</h2>
        <p className="pl-card-body">Closing a round opens the next one. This time nobody has yet, so anyone can open it.</p>
        <div className="pl-card-actions">
          <Primary onClick={island.openRound} disabled={!island.canOpenRound}>
            Open a round
          </Primary>
        </div>
        <StatusNote island={island} />
        {island.paused && <p className="pl-card-paused">The island is paused for now. Your cUSDT is safe.</p>}
      </div>
    );
  }

  if (kind === "found") {
    const closing = island.phase === "closing";
    const finder = round?.found?.value ?? 0;
    return (
      <div className="pl-panel pl-card" data-card="found">
        <Eyebrow>{`ROUND #${round?.id ?? "?"} · THE TREASURE IS FOUND`}</Eyebrow>
        <h2 className="face-display pl-card-title pl-card-title-medium">{finder > 0 ? `Book ${finder} found it.` : "It is found."}</h2>
        <p className="pl-card-body">{CLOSE_BODY}</p>
        <div className="pl-card-actions">
          <Primary onClick={island.settle} disabled={closing || !island.canSettle} spinner={closing}>
            {closing ? "Closing the round" : "Close the round"}
          </Primary>
        </div>
        {closing && <p className="pl-card-note">{WAITS["The treasure is found. Closing the round."]}</p>}
      </div>
    );
  }

  const short = island.balance !== null && island.balance < ISLAND_ENTRY_FEE;
  const busy = island.phase === "busy";
  return (
    <div className="pl-panel pl-card" data-card={island.paused ? "paused" : "ready"}>
      <Eyebrow>{pot === null ? `ROUND #${round?.id ?? "?"}` : `ROUND #${round?.id ?? "?"} · POT ${pot}`}</Eyebrow>
      <h2 className="face-display pl-card-title pl-card-title-medium">Six shovels. One pot.</h2>
      <p className="pl-card-body">
        {"5 cUSDT buys a book of six shovels. Find the treasure before anyone else and the whole pot is yours."}
        {short && " Your balance is short of the 5 cUSDT fee."}
      </p>
      {/* Said before the player pays (j13 rule 6): what a book is for and what happens to it when someone else wins. */}
      <p className="pl-card-small il-rule">{`${PRICE_SPLIT} ${BOOK_RULE}`}</p>
      <div className="pl-card-actions">
        {short ? (
          <Primary onClick={island.getTestMoney} disabled={busy}>
            Get 100 test cUSDT
          </Primary>
        ) : (
          <Primary onClick={island.buy} disabled={!island.canBuy}>
            Buy a book · 5 cUSDT
          </Primary>
        )}
        {island.balance === null && (
          <Ghost onClick={island.getTestMoney} disabled={busy}>
            Get 100 test cUSDT
          </Ghost>
        )}
      </div>
      <StatusNote island={island} />
      {island.paused && <p className="pl-card-paused">New books are paused for now. Your cUSDT is safe.</p>}
      <OtherWay way={SOLO_WAY} />
      <p className="pl-card-small pl-card-fine">{DISCLAIMER}</p>
    </div>
  );
}

/** The end of a round the player closed, in the place of the action panel. */
export function IslandResult({ island, reduced, roundHref }: { island: Island; reduced: boolean; roundHref: (roundId: bigint) => string }) {
  const number = useRef<HTMLSpanElement>(null);
  const result = island.result;
  const paid = result !== null && result.mine && !result.deferred;
  useAmountCount(paid ? result.payout : null, reduced, number, 0);
  if (result === null) return null;

  let eyebrow = `ROUND #${result.roundId}`;
  let title = `Book ${result.winningBook} found it.`;
  let body = `The pot went to its finder, and the next round is open. ${REVEAL_NOTE}`;
  if (result.mine && result.deferred) {
    eyebrow = `ROUND #${result.roundId} · YOU FOUND IT`;
    title = "The pot is waiting.";
    body = "The round is closed and the pot is yours, but the payment could not go out in the same step. Claim it when you like.";
  } else if (result.mine) {
    eyebrow = `ROUND #${result.roundId} · YOU FOUND IT`;
    title = "The pot is yours.";
    body = `${result.payout === null ? "The payment arrives encrypted, so only your own key can open the amount." : "The payment arrived encrypted and your own key opened it."} ${REVEAL_NOTE}`;
  }
  const check = (
    <Link className="btn btn-large btn-ghost pl-button" href={roundHref(result.roundId)}>
      {`Check round ${result.roundId}`}
    </Link>
  );

  return (
    <div className="pl-panel pl-card pl-result" data-card="finished">
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="face-display pl-card-title pl-card-title-medium">{title}</h2>
      {paid &&
        (result.payout !== null ? (
          // The amount shown is the payment the player's own key opened, not the pot's public figure.
          <p className="face-display pl-prize">
            +<span ref={number}>0</span> cUSDT
          </p>
        ) : island.hasPermit ? (
          <p className="pl-prize-wait">
            <Spinner size={14} />
            Opening your payout
          </p>
        ) : (
          <p className="pl-prize-wait">Your payout is sealed. Press Show by your balance to open it.</p>
        ))}
      <p className="pl-card-body">{body}</p>
      <div className="pl-card-actions">
        {result.mine && result.deferred ? (
          <Primary onClick={() => island.claim(result.roundId)} disabled={island.phase === "busy"}>
            Claim the pot
          </Primary>
        ) : (
          <Primary onClick={island.dismiss}>Play the next round</Primary>
        )}
        {check}
      </div>
    </div>
  );
}

/** What the screen itself has noticed, beyond the engine's view. */
export type IslandNotes = {
  /** The player's first book of the round has just appeared. */
  buried: boolean;
  /** A round the player held a book in was closed by someone else. */
  turned: bigint | null;
  /** The book the rack shows was not counted. */
  uncounted: boolean;
  /** The board is holding the round that has just closed. */
  holding: boolean;
};

/** The banner for the one thing worth saying right now. */
export function islandBanner(island: Island, seat: Seat, notes: IslandNotes, openRound: (roundId: bigint) => void): BannerContent | null {
  const error = island.error;
  if (error !== null) {
    if (error.code === "balance-short") return { key: `error:${error.code}`, title: error.message, error: true, action: { label: "Get 100 test cUSDT", onClick: island.getTestMoney } };
    if (error.code === "round-won") {
      return { key: `error:${error.code}`, title: error.message, error: true, action: island.canSettle ? { label: "Close the round", onClick: island.settle } : undefined };
    }
    return { key: `error:${error.code}`, title: error.message, error: true, action: { label: "Try again", onClick: island.retry } };
  }
  const seatError = seat.error;
  if (seatError !== null && seatError.code === LINK_EXISTING_CODE) {
    return {
      key: `seat:${seatError.code}`,
      title: seatError.message,
      body: "That Google or email already has a Soodu wallet. To use it, sign out of this guest first. The guest's test cUSDT stays behind.",
      error: true,
      action: { label: "Sign out of guest", onClick: seat.signOut },
    };
  }
  if (seatError !== null && island.player === null) {
    return { key: `seat:${seatError.code}`, title: seatError.message, error: true, action: { label: "Try again", onClick: seat.retry } };
  }
  if (notes.holding) return null;

  if (island.phase === "closing" && island.books.length > 0) {
    return { key: "closing", title: island.status ?? "Closing the round", body: "One transaction pays the pot and opens the next round. About 6 s." };
  }
  if (island.phase === "won" && island.books.length > 0) {
    const finder = island.round?.found?.value ?? 0;
    const mine = island.books.some((book) => book.bookId === finder);
    return { key: "won", title: mine ? "You found the treasure." : `Book ${finder} found the treasure first.`, body: mine ? CLOSE_BODY : `Your unused shovels in this round are void. ${CLOSE_BODY}` };
  }
  const claim = island.claims[0];
  if (claim !== undefined && island.result === null) {
    return { key: `claim:${claim}`, title: `Round ${claim}: your pot is waiting.`, body: "The payment could not go out when the round closed.", action: { label: "Claim the pot", onClick: () => island.claim(claim) } };
  }
  if (notes.turned !== null) {
    const turned = notes.turned;
    return { key: `turned:${turned}`, title: `Round ${turned} is closed. Someone found the treasure.`, body: "A new round is open with a new treasure.", action: { label: `Check round ${turned}`, onClick: () => openRound(turned) } };
  }
  if (notes.uncounted) return { key: "uncounted", title: "This book was not counted.", body: UNCOUNTED_BODY };
  if (island.player !== null && !island.hasPermit && island.books.some((book) => book.digs.length > 0)) {
    return { key: "sealed", title: "Your clues are sealed on this device.", body: "Sign once and your own key opens them.", action: { label: "Show my clues", onClick: island.showPrivate } };
  }
  if (island.player !== null && soloIsSending(seat.phase)) {
    return { key: "solo", title: "Your solo hunt is still sending.", body: "Both games use one wallet, so the island waits its turn." };
  }
  if (notes.buried) return { key: "buried", title: BURIED_NOTE };
  if (island.watchError !== null) return { key: "watch", title: island.watchError };
  return null;
}
