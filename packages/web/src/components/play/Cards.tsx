"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { DISCLAIMER } from "@/lib/disclaimer";
import { easeOutExpo } from "@/lib/ease";
import { ENTRY_FEE } from "@/lib/game/contracts";
import { formatCusdt, type GameActions, type GameView, SHOVELS } from "@/lib/game/machine";
import { type StartMeasure, startLine } from "@/lib/game/startClock";
import { CLUE_SENTENCES, CLUE_WORDS, FINISHED_REVEAL_NOTE, heatHex, ISLAND_WAY, LINK_EXISTING_CODE, PRIZE_LABELS } from "./copy";
import { Spinner, Tick } from "./Icons";
import { paddingShovel } from "./flight";
import { squareName } from "./squareName";

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
const EASE_OUT_BACK = [0.34, 1.56, 0.64, 1] as const;
const PRIZE_COUNT_MS = 900;

/** The wrapper that places a card and the motion that brings it in: up 24px and in over 500ms, out over 300ms. */
export function CardMotion({ reduced, children }: { reduced: boolean; children: ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: reduced ? 0 : 24 }}
      animate={{ opacity: 1, y: 0, transition: { duration: reduced ? 0.2 : 0.5, ease: EASE_OUT_EXPO } }}
      exit={{ opacity: 0, y: reduced ? 0 : 24, transition: { duration: reduced ? 0.2 : 0.3, ease: EASE_OUT_EXPO } }}
    >
      {children}
    </motion.div>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="hero-chip pl-eyebrow">
      <span className="hero-chip-dot" aria-hidden />
      {children}
    </p>
  );
}

function PrizeChips() {
  return (
    <ul className="pl-chips" aria-label="Prize for finding the treasure on each dig">
      {PRIZE_LABELS.map(({ dig, prize }) => (
        <li key={dig} className="pl-prize-chip">{`Dig ${dig} · ${prize}`}</li>
      ))}
    </ul>
  );
}

export function Primary({ children, onClick, disabled = false, spinner = false }: { children: ReactNode; onClick?: () => void; disabled?: boolean; spinner?: boolean }) {
  return (
    <button type="button" className="btn btn-large pl-button" onClick={onClick} disabled={disabled}>
      {spinner && <Spinner size={14} />}
      {children}
    </button>
  );
}

export function Ghost({ children, onClick, disabled = false }: { children: ReactNode; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="btn btn-large btn-ghost pl-button" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

const CHECKLIST = [
  { text: "Minting 100 test cUSDT", time: "about 10 s" },
  { text: "Sealing your entry fee", time: "about 20 s the first time: your browser downloads Zama's keys" },
  { text: "Starting your hunt", time: "about 10 s" },
  { text: "Checking your fee went through", time: "about 15 s" },
] as const;

function stepOf(status: string | null): number | null {
  if (status === null) return null;
  if (status === "Minting 100 test cUSDT") return 0;
  if (status === "100 test cUSDT added" || status === "Sealing your entry fee") return 1;
  if (status === "Starting your hunt") return 2;
  if (/^Hunt \d+ started$/.test(status)) return 3;
  return null;
}

export function Ring({ state }: { state: "empty" | "active" | "done" }) {
  return (
    <span className="pl-step-ring" data-state={state} aria-hidden>
      {state === "done" && <Tick size={12} />}
    </span>
  );
}

function Checklist({ view, startedId }: { view: GameView; startedId: bigint | null }) {
  const active = useRef(-1);
  const minted = useRef(false);
  const step = stepOf(view.status);
  if (step !== null) active.current = Math.max(active.current, step);
  if (view.status === "Minting 100 test cUSDT") minted.current = true;

  if (startedId !== null) {
    return (
      <ul className="pl-steps" aria-live="polite">
        <li className="pl-step">
          <Ring state="done" />
          <span className="pl-step-text">{`Hunt #${startedId} started`}</span>
        </li>
      </ul>
    );
  }
  const rows = CHECKLIST.map((row, index) => ({ ...row, index })).filter((row) => row.index !== 0 || minted.current);
  return (
    <ul className="pl-steps" aria-live="polite">
      {rows.map((row) => {
        const state = row.index < active.current ? "done" : row.index === active.current ? "active" : "empty";
        return (
          <li key={row.index} className="pl-step" data-state={state}>
            <Ring state={state} />
            <span className="pl-step-text">
              {row.text}
              <span className="pl-step-time">{row.time}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The way to the game's other mode, on the cards a player reads before paying. */
export function OtherWay({ way }: { way: { lead: string; link: string; href: string } }) {
  return (
    <p className="pl-card-small pl-other">
      {way.lead}{" "}
      <Link href={way.href} prefetch={false}>
        {way.link}
      </Link>
    </p>
  );
}

/** The card on the left for every phase before the first dig. */
export function PhaseCard({ view, actions, startedId }: { view: GameView; actions: GameActions; startedId: bigint | null }) {
  const { phase } = view;
  if (phase === "loading" || phase === "signed-out" || phase === "signing-in") {
    const loading = phase === "loading";
    const signingIn = phase === "signing-in";
    return (
      <div className="pl-panel pl-card" data-card={phase}>
        <Eyebrow>THE ISLAND IS LIVE ON SEPOLIA</Eyebrow>
        <h1 className="face-display pl-card-title pl-card-title-large">Ready to dig?</h1>
        <p className="pl-card-body">Play as a guest in one tap. We hand you 100 test cUSDT and pay every fee.</p>
        <div className="pl-card-actions">
          <Primary onClick={actions.playAsGuest} disabled={loading || signingIn} spinner={loading || signingIn}>
            {signingIn ? "Making your wallet" : "Play as guest"}
          </Primary>
          <Ghost onClick={actions.signIn} disabled={loading || signingIn}>
            Sign in with Google or email
          </Ghost>
        </div>
        {loading && <p className="pl-card-note">Waking the island</p>}
        {phase === "signed-out" && <p className="pl-card-small">A guest wallet lives in this browser for 30 days. Sign in any time to keep it.</p>}
        <OtherWay way={ISLAND_WAY} />
        <p className="pl-card-small pl-card-fine">{DISCLAIMER}</p>
      </div>
    );
  }

  if (phase === "starting" || startedId !== null) {
    return (
      <div className="pl-panel pl-card" data-card="starting">
        <Checklist view={view} startedId={startedId} />
      </div>
    );
  }

  const short = view.balance !== null && view.balance < ENTRY_FEE;
  const paused = phase === "paused";
  return (
    <div className="pl-panel pl-card" data-card={paused ? "paused" : "ready"}>
      <Eyebrow>YOUR HUNT</Eyebrow>
      <h2 className="face-display pl-card-title pl-card-title-medium">One treasure. Six shovels.</h2>
      <p className="pl-card-body">
        {"5 cUSDT starts a hunt. Find the treasure on dig 1 and win 100 cUSDT. Dig 6 still pays 1."}
        {short && " Your balance is short of the 5 cUSDT fee."}
      </p>
      <PrizeChips />
      <div className="pl-card-actions">
        {short ? (
          <Primary onClick={actions.getTestMoney} disabled={paused}>
            Get 100 test cUSDT
          </Primary>
        ) : (
          <Primary onClick={actions.start} disabled={paused}>
            Start a hunt · 5 cUSDT
          </Primary>
        )}
      </div>
      {paused && <p className="pl-card-paused">New hunts are paused for now. Your cUSDT is safe.</p>}
      <OtherWay way={ISLAND_WAY} />
      <p className="pl-card-small pl-card-fine">{DISCLAIMER}</p>
    </div>
  );
}

function PrizeLine({ prize, opened, reduced }: { prize: bigint; opened: boolean; reduced: boolean }) {
  const number = useRef<HTMLParagraphElement>(null);
  const target = Number(prize / 1_000_000n);
  useEffect(() => {
    const element = number.current;
    if (!element || !opened) return;
    if (reduced) {
      element.textContent = `+${formatCusdt(prize)} cUSDT`;
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = () => {
      const progress = Math.min(1, (performance.now() - start) / PRIZE_COUNT_MS);
      element.textContent = `+${Math.round(target * easeOutExpo(progress))} cUSDT`;
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [opened, reduced, target, prize]);

  if (!opened) {
    return (
      <p className="pl-prize-wait">
        <Spinner size={14} />
        Opening your prize
      </p>
    );
  }
  return (
    <p ref={number} className="face-display pl-prize">
      {`+${reduced ? formatCusdt(prize) : 0} cUSDT`}
    </p>
  );
}

/** The result of a finished hunt, in the place of the action panel. */
export function ResultCard({ view, actions, reduced }: { view: GameView; actions: GameActions; reduced: boolean }) {
  const result = view.result;
  if (result === null) return null;
  const hit = view.hunt?.hitIndex ?? null;
  const won = result.paid && hit !== null && result.prize > 0n;
  let eyebrow = `HUNT #${result.huntId}`;
  let title = "No treasure this time.";
  let body = `Your six clues stand. ${FINISHED_REVEAL_NOTE}`;
  if (won) {
    eyebrow = `HUNT #${result.huntId} · FOUND ON DIG ${(hit ?? 0) + 1}`;
    title = "You found it.";
    body = `Your prize arrived encrypted, so only you can see it. ${FINISHED_REVEAL_NOTE}`;
  } else if (!result.paid) {
    title = "This hunt was not paid.";
    body = "The fee did not go through, so this hunt could not win, and nothing was spent.";
  }
  return (
    <div className="pl-panel pl-card pl-result" data-card="finished">
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="face-display pl-card-title pl-card-title-medium">{title}</h2>
      {/* The amount shown is the payout the player's own key opened, not the rule's figure for that dig. */}
      {won && <PrizeLine prize={result.payout ?? result.prize} opened={result.payout !== null} reduced={reduced} />}
      <p className="pl-card-body">{body}</p>
      <div className="pl-card-actions">
        <Primary onClick={actions.newHunt}>Play again</Primary>
        <Link className="btn btn-large btn-ghost pl-button" href={`/hunt/${result.huntId}`}>
          Check this hunt
        </Link>
      </div>
    </div>
  );
}

export interface BannerContent {
  key: string;
  title: string;
  body?: string;
  error?: boolean;
  action?: { label: string; onClick: () => void };
}

/**
 * The banner for the one thing worth saying right now, top centre. `waited` is the player's own measured wait for
 * the hunt that has just started, and adds its line under "A treasure is buried".
 */
export function bannerFor(view: GameView, actions: GameActions, buried: boolean, waited: StartMeasure | null = null): BannerContent | null {
  const error = view.error;
  if (error !== null) {
    if (error.code === LINK_EXISTING_CODE) {
      return {
        key: `error:${error.code}`,
        title: error.message,
        body: "That Google or email already has a Soodu wallet. To use it, sign out of this guest first. The guest's test cUSDT stays behind.",
        error: true,
        action: { label: "Sign out of guest", onClick: actions.signOut },
      };
    }
    return { key: `error:${error.code}`, title: error.message, error: true, action: { label: "Try again", onClick: actions.retry } };
  }
  switch (view.phase) {
    case "padding":
      return {
        key: "padding",
        title: `Sealing your hunt: shovel ${paddingShovel(view)} of ${SHOVELS}`,
        body: "So nobody can tell when you stopped, we dig your remaining shovels on a square you already dug. Each one is encrypted fresh.",
      };
    case "needs-square":
      return { key: "needs-square", title: "This device does not know your earlier squares.", body: "Tap any square to dig your next shovel." };
    case "finishing":
      return { key: "finishing", title: "Closing your hunt", body: "Your prize, if any, is paid in this step, encrypted. About 10 s." };
    default:
      if (!buried) return null;
      return { key: "buried", title: "A treasure is buried. Nobody can see where: not you, not us, not the chain.", body: waited === null ? undefined : startLine(waited) };
  }
}

export type BannerSlot = "top" | "bottom";

/** How a banner moves: which slot it is in, whether it is crossing from the other slot, and reduced motion. */
export interface BannerMotion {
  slot: BannerSlot;
  moved: boolean;
  reduced: boolean;
}

const MOVE_OUT_S = 0.15;
const MOVE_IN_S = 0.25;
const RISE_S = 0.4;

function offsetFor(motion: BannerMotion): number {
  if (motion.reduced) return 0;
  return motion.slot === "bottom" ? 16 : -16;
}

// A banner crossing slots fades out in 150ms, then fades in 250ms in the new slot. The bottom slot rises into place.
const bannerVariants = {
  hidden: (motion: BannerMotion) => ({ opacity: 0, y: offsetFor(motion) }),
  shown: (motion: BannerMotion) => {
    const delay = motion.moved ? MOVE_OUT_S : 0;
    const fade = motion.reduced ? 0.2 : motion.moved || motion.slot === "bottom" ? MOVE_IN_S : RISE_S;
    return {
      opacity: 1,
      y: 0,
      transition: { opacity: { duration: fade, delay, ease: EASE_OUT_EXPO }, y: { duration: motion.reduced ? 0 : RISE_S, delay, ease: EASE_OUT_EXPO } },
    };
  },
  gone: (motion: BannerMotion) => ({
    opacity: 0,
    ...(motion.moved ? {} : { y: offsetFor(motion) }),
    transition: { duration: motion.reduced ? 0.2 : motion.moved ? MOVE_OUT_S : 0.3, ease: EASE_OUT_EXPO },
  }),
};

export function Banner({ banner, motion: how }: { banner: BannerContent; motion: BannerMotion }) {
  return (
    <motion.div
      className="pl-panel pl-banner"
      data-error={banner.error ? "yes" : "no"}
      role={banner.error ? "alert" : "status"}
      variants={bannerVariants}
      custom={how}
      initial="hidden"
      animate="shown"
      exit="gone"
    >
      <div className="pl-banner-text">
        <p className="pl-banner-title">{banner.title}</p>
        {banner.body !== undefined && <p className="pl-banner-body">{banner.body}</p>}
      </div>
      {banner.action !== undefined && (
        <button type="button" className="btn btn-small pl-banner-button" onClick={banner.action.onClick}>
          {banner.action.label}
        </button>
      )}
    </motion.div>
  );
}

export interface ClueCardData {
  key: string;
  square: number;
  clue: number;
  unpaid: boolean;
}

const UNPAID_HUNT = "This hunt was not paid, so this clue says nothing.";

export function ClueCardView({ card, reduced, unpaidText = UNPAID_HUNT }: { card: ClueCardData; reduced: boolean; unpaidText?: string }) {
  const colour = card.unpaid ? "#B9A8D6" : heatHex(card.clue);
  return (
    <motion.div
      className="pl-panel pl-clue"
      aria-label={`${squareName(card.square)}`}
      initial={{ opacity: 0, scale: reduced ? 1 : 0.9 }}
      animate={{ opacity: 1, scale: 1, transition: { duration: reduced ? 0.2 : 0.35, ease: EASE_OUT_BACK } }}
      exit={{ opacity: 0, transition: { duration: reduced ? 0.2 : 0.4 } }}
    >
      <p className="face-display pl-clue-word" style={{ color: colour }}>
        {card.unpaid ? "?" : CLUE_WORDS[card.clue]}
      </p>
      <p className="pl-clue-text">{card.unpaid ? unpaidText : CLUE_SENTENCES[card.clue]}</p>
    </motion.div>
  );
}

export function useTimedState<T>(): [T | null, (value: T, ms: number) => void] {
  const [value, setValue] = useState<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const show = (next: T, ms: number) => {
    if (timer.current !== null) clearTimeout(timer.current);
    setValue(next);
    timer.current = setTimeout(() => setValue(null), ms);
  };
  return [value, show];
}
