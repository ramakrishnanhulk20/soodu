"use client";

import { AnimatePresence } from "motion/react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Banner, CardMotion } from "@/components/play/Cards";
import { ChainToggle, type ChainChoice } from "@/components/play/ChainToggle";
import { CHAIN_VIEW, STAGES } from "@/components/play/copy";
import { candidateCount, flightOf, readingsOf } from "@/components/play/flight";
import { BalanceChip, ChainCaption, CounterPanel, PlayerChip, Rack, StatusPanel } from "@/components/play/Hud";
import { CompassIcon, SpeakerIcon, Spinner } from "@/components/play/Icons";
import { squareName } from "@/components/play/squareName";
import { StageCanvas, useBannerSlot, useClueCard, useFlightRing, usePicker, useStage } from "@/components/play/stage";
import { ISLAND_ENTRY_FEE } from "@/lib/game/contracts";
import { boardOf, rackBook, rackOf } from "@/lib/game/islandBoard";
import type { IslandBookView } from "@/lib/game/islandMachine";
import type { GameActions, GameView } from "@/lib/game/machine";
import type { Island } from "@/lib/game/useIsland";
import { candidatesAfter } from "@/lib/heat";
import { BOOK_RULE, ISLAND_CHAIN_CAPTION, isBoughtNote, isBuying, UNCOUNTED_CLUE_TEXT, WAITS } from "./copy";
import { cardKey, cardKindOf, IslandCard, IslandResult, islandBanner, type Seat } from "./IslandCards";
import { bookWords, IslandTopLeft, PotPanel } from "./IslandHud";
import "@/components/hero/hero-layout.css";
import "@/components/play/play.css";
import "@/components/play/textOnMainThread";
import "./island-play.css";

const BOUGHT_CARD_MS = 1200;
const BURIED_BANNER_FROM_MS = 1500;
const BURIED_BANNER_MS = 4000;
const TURNED_BANNER_MS = 12_000;

/** The player's side of a round as the board last showed it, kept so a round that has just closed stays on screen. */
type Kept = { roundId: bigint; board: GameView; rack: GameView | null; book: IslandBookView | null };

/**
 * The shared island's screen. It stands on the same board as the solo screen, and adds what only a shared round
 * has: one pot, the other players' books, and the moment someone finds the treasure and the round is closed.
 * It never digs for the player and never asks for test money by itself (ARCHITECTURE j13, rules 1 and 7).
 */
export function IslandScreen({ island, seat, sound = false, roundHref }: { island: Island; seat: Seat; sound?: boolean; roundHref: (roundId: bigint) => string }) {
  const stage = useStage(sound);
  const { director, clock, layout, sounds, muted } = stage;
  const reduced = stage.reduced;
  const router = useRouter();
  const [choice, setChoice] = useState<ChainChoice>("you");
  const [boughtBook, setBoughtBook] = useState<number | null>(null);
  const [buried, setBuried] = useState(false);
  const [turned, setTurned] = useState<bigint | null>(null);

  const liveBoard = boardOf(island, seat.isGuest);
  const kept = useRef<Kept | null>(null);
  if (island.round !== null && liveBoard.hunt !== null) {
    kept.current = { roundId: island.round.id, board: liveBoard, rack: rackOf(island, seat.isGuest), book: rackBook(island) };
  }
  const result = island.result;
  // After a settle the chain's open round is the next one, where the player holds nothing yet. The board keeps
  // showing the round that closed, chest and all, until the result card is dismissed.
  const held = result !== null && kept.current !== null && kept.current.roundId === result.roundId ? kept.current : null;
  const holding = held !== null;
  // Only the digs are held: the balance, the player and the rest are the ones of this moment.
  const board: GameView = held === null ? liveBoard : { ...liveBoard, hunt: held.board.hunt, phase: "finished" };
  const rack: GameView | null = held === null ? rackOf(island, seat.isGuest) : held.rack === null ? null : { ...liveBoard, hunt: held.rack.hunt, phase: "finished" };
  const book = held === null ? rackBook(island) : held.book;

  const hunt = board.hunt;
  const roundKey = hunt === null ? null : hunt.id;
  const chainView = choice === "chain" && hunt !== null;
  const flight = flightOf(board);
  const readings = readingsOf(hunt?.digs ?? []);
  const count = readings.length === 0 ? null : candidateCount(readings);
  const readingsKey = readings.map((reading) => `${reading.square}:${reading.clue}`).join(",");
  const candidates = useMemo(() => new Set(candidatesAfter(readings)), [readingsKey]);
  const dugKey = (hunt?.digs ?? []).map((dig) => dig.square ?? "").join(",");
  const dug = useMemo(() => new Set((hunt?.digs ?? []).flatMap((dig) => (dig.square === null ? [] : [dig.square]))), [dugKey]);
  // In the chain view the board is not the player's to pick from: the view shows what the chain holds, not the game.
  const canPick = island.canDig && island.phase === "digging" && !chainView && !holding;

  // Runs before setView below, so the view is drawn the way the chain view wants it.
  useEffect(() => {
    director?.setChain(chainView);
  }, [director, chainView]);

  useEffect(() => {
    director?.setView(board);
  });

  // A new round always opens on what the player sees.
  useEffect(() => {
    setChoice("you");
  }, [roundKey]);

  const ring = useFlightRing(stage, flight);

  // A book that has just been bought shows its number for a moment. The first one of a round is followed by the
  // banner that says the treasure is already buried.
  const before = useRef<{ ids: number[]; roundId: bigint | null } | null>(null);
  // The engine names the new book one step before it lists it, so the buy is remembered rather than read off the
  // step before. A book that shows up with no buy behind it (the page loading, a sign-in) is not announced.
  const buyInFlight = useRef(false);
  useEffect(() => {
    if (isBuying(island.status)) buyInFlight.current = true;
    const was = before.current;
    const ids = island.books.map((entry) => entry.bookId);
    const roundId = island.round?.id ?? null;
    before.current = { ids, roundId };
    if (was === null) return;
    const fresh = ids.find((id) => !was.ids.includes(id));
    if (fresh !== undefined && buyInFlight.current) {
      buyInFlight.current = false;
      setBoughtBook(fresh);
      setTimeout(() => setBoughtBook(null), BOUGHT_CARD_MS);
      if (was.ids.length === 0) {
        setTimeout(() => setBuried(true), BURIED_BANNER_FROM_MS);
        setTimeout(() => setBuried(false), BURIED_BANNER_FROM_MS + BURIED_BANNER_MS);
      }
    }
    // Someone else closed a round this player held a book in: nothing of theirs says so, so the screen does.
    if (was.roundId !== null && roundId !== null && roundId > was.roundId && was.ids.length > 0 && island.result === null) {
      const closed = was.roundId;
      setTurned(closed);
      setTimeout(() => setTurned((now) => (now === closed ? null : now)), TURNED_BANNER_MS);
    }
  });

  const clueCard = useClueCard(stage, hunt);
  const picker = usePicker(stage, { canPick, dug, onDig: island.dig });
  const { selected } = picker;
  const selectedRuledOut = selected >= 0 && !candidates.has(selected);

  const phase = holding ? "finished" : island.phase;
  const uncounted = !holding && book !== null && book.counted === false;
  const banner = islandBanner(island, seat, { buried, turned, uncounted, holding }, (roundId) => router.push(roundHref(roundId)));
  const hitSquare = hunt !== null && hunt.hitIndex !== null ? (hunt.digs[hunt.hitIndex]?.square ?? -1) : -1;
  // The square whose ring, chest or clue card is on show: the banner must not cover it.
  let focusSquare = -1;
  if (flight !== null) focusSquare = flight.square;
  else if (hitSquare >= 0) focusSquare = hitSquare;
  else if (clueCard !== null) focusSquare = clueCard.square;

  const slots = useBannerSlot(stage, { phase, focusSquare, bannerKey: banner === null ? null : banner.key, chainView });
  const slot = slots.slot;

  const stageNow = flight !== null && flight.stage >= 0 ? STAGES[flight.stage] : null;
  let statusLine: string | null = null;
  let statusSub: string | null = null;
  if (stageNow !== null) {
    statusLine = stageNow.line;
    statusSub = stageNow.sub;
  } else if (!holding && island.status !== null && island.phase === "busy") {
    statusLine = island.status;
    statusSub = WAITS[island.status] ?? null;
  } else if (book !== null) {
    // Nothing is in flight, so the line under the rack says which book these six shovels are, and the engine's last
    // note. While the round is closing the banner carries that news, so it is not said twice.
    statusLine = bookWords(book);
    // The note of a book just bought only repeats the line above it.
    statusSub = holding || island.phase === "closing" || isBoughtNote(island.status) ? null : island.status;
  }

  const cardKind = holding ? null : cardKindOf(island, seat, boughtBook);
  const hudLive = hunt !== null;
  const short = island.balance !== null && island.balance < ISLAND_ENTRY_FEE;
  const finder = island.round?.found?.value ?? 0;

  const chips: GameActions = {
    playAsGuest: seat.playAsGuest,
    signIn: seat.signIn,
    signOut: seat.signOut,
    showPrivate: island.showPrivate,
    getTestMoney: island.getTestMoney,
    start: island.buy,
    dig: island.dig,
    stop: () => undefined,
    retry: island.retry,
    newHunt: island.dismiss,
  };

  let action: React.ReactNode = null;
  if (result !== null) {
    action = <IslandResult island={island} reduced={reduced} roundHref={roundHref} />;
  } else if (hudLive && island.phase === "won") {
    action = (
      <div className="pl-panel pl-action-panel">
        <p className="pl-action-hint">{`Book ${finder} found the treasure.`}</p>
        <button type="button" className="btn btn-large pl-dig pl-button" onClick={island.settle} disabled={!island.canSettle}>
          Close the round
        </button>
      </div>
    );
  } else if (hudLive && island.phase === "closing") {
    action = (
      <div className="pl-panel pl-action-panel">
        <p className="pl-action-hint il-action-wait">
          <Spinner size={14} />
          Closing the round
        </p>
      </div>
    );
  } else if (hudLive && island.phase === "digging") {
    action = (
      <div className="pl-panel pl-action-panel">
        {selected >= 0 && canPick ? (
          <button type="button" className="btn btn-large pl-dig" onClick={picker.digSelected}>
            {`Dig ${squareName(selected)}`}
          </button>
        ) : (
          <p className="pl-action-hint">{chainView ? CHAIN_VIEW.digHint : island.canDig ? "Tap a square to dig" : "Checking your last dig"}</p>
        )}
      </div>
    );
  } else if (hudLive && island.phase === "ready") {
    // Every book the player holds in this round is used up or was not counted. The rule is said again before they pay.
    action = (
      <div className="pl-panel pl-action-panel il-again">
        <p className="il-again-rule">{BOOK_RULE}</p>
        {short ? (
          <button type="button" className="btn btn-large pl-dig" onClick={island.getTestMoney}>
            Get 100 test cUSDT
          </button>
        ) : (
          <button type="button" className="btn btn-large pl-dig pl-button" onClick={island.buy} disabled={!island.canBuy}>
            Buy another book · 5 cUSDT
          </button>
        )}
        {island.paused && <p className="pl-card-paused">New books are paused for now. Your cUSDT is safe.</p>}
      </div>
    );
  }

  return (
    <div
      ref={stage.rootRef}
      className="pl-root il-root"
      data-lenis-prevent
      data-phase={phase}
      data-layout={layout ?? ""}
      data-result={result !== null ? "yes" : "no"}
      data-selected={selected >= 0 ? squareName(selected) : ""}
    >
      <StageCanvas
        stage={stage}
        picker={picker}
        ruledOut={selectedRuledOut}
        ring={ring}
        clueCard={clueCard}
        chainView={chainView}
        onRest={slots.decideSlot}
        unpaidText={UNCOUNTED_CLUE_TEXT}
      />

      <div className="pl-hud">
        <div className="pl-topbar">
          <IslandTopLeft island={island} toggle={hudLive} choice={choice} onChoice={setChoice} />
          <div className="pl-topright">
            {sounds !== null && (
              <button type="button" className="pl-sound" aria-pressed={!muted} aria-label={muted ? "Turn sound on" : "Turn sound off"} onClick={stage.toggleSound}>
                <SpeakerIcon muted={muted} />
              </button>
            )}
            <BalanceChip view={board} actions={chips} />
            <PlayerChip view={board} actions={chips} where="top" />
          </div>
        </div>

        <div ref={stage.sheetRef} className="pl-sheet">
          {hudLive && <ChainToggle value={choice} onChange={setChoice} where="sheet" />}
          {chainView && <ChainCaption huntId={null} body={ISLAND_CHAIN_CAPTION} />}
          <div ref={slots.topSlotRef} className="pl-banner-slot" data-slot="top">
            <AnimatePresence mode="wait" custom={{ slot: "top", moved: slots.moved, reduced }}>
              {banner !== null && slot === "top" && <Banner key={banner.key} banner={banner} motion={{ slot: "top", moved: slots.moved, reduced }} />}
            </AnimatePresence>
          </div>

          <div className="pl-card-pos">
            <AnimatePresence mode="wait">
              {cardKind !== null && (
                <CardMotion key={cardKey(cardKind)} reduced={reduced}>
                  <IslandCard kind={cardKind} island={island} seat={seat} boughtBook={boughtBook} />
                </CardMotion>
              )}
            </AnimatePresence>
          </div>

          <div className="pl-bottom-centre" data-claims="no">
            <div className="pl-banner-slot" data-slot="bottom">
              <AnimatePresence mode="wait" custom={{ slot: "bottom", moved: slots.moved, reduced }}>
                {banner !== null && slot === "bottom" && <Banner key={banner.key} banner={banner} motion={{ slot: "bottom", moved: slots.moved, reduced }} />}
              </AnimatePresence>
            </div>
            {hudLive && rack !== null && <Rack view={rack} clock={clock} chain={chainView} reduced={reduced} prizes={false} />}
            {hudLive && <StatusPanel line={statusLine} sub={statusSub} />}
          </div>

          <div className="pl-row">
            {hudLive && <CounterPanel count={count} reduced={reduced} chain={chainView} huntId={null} captionBody={ISLAND_CHAIN_CAPTION} />}
            <div ref={stage.actionRef} className="pl-action">
              {action}
            </div>
          </div>

          <PotPanel island={island} reduced={reduced} roundHref={roundHref} />
          <PlayerChip view={board} actions={chips} where="sheet" />
        </div>

        <button type="button" className="pl-reset" aria-label="Reset view" title="Reset view" onClick={stage.resetView}>
          <CompassIcon size={20} />
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {selected >= 0 ? `${squareName(selected)} selected` : ""}
      </span>
    </div>
  );
}
