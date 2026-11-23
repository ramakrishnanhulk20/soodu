"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckIsland } from "@/components/check/CheckIsland";
import { CheckClock } from "@/components/check/clock";
import { HuntPicker } from "@/components/check/HuntPicker";
import { Mark } from "@/components/hero/Mark";
import type { Layout } from "@/components/island/constants";
import { address as SOLO_HUNT_ADDRESS } from "@/data/abi/SoloHunt";
import { DISCLAIMER } from "@/lib/disclaimer";
import { FrameBus } from "@/lib/frameBus";
import { ACL_ADDRESS } from "@/lib/game/peek";
import { parseHuntId } from "@/lib/game/reveal";
import { Lock } from "./Lock";
import { type CardId, ETHERSCAN, type PeekCard, type PeekRow, type RowStatus, cardsOf, refusalsOf, shortHandle, sublineOf, verdictOf } from "./model";
import { usePeek } from "./usePeek";
import "@/components/hero/hero-layout.css";
import "@/components/play/textOnMainThread";
import "@/components/check/check.css";
import "./peek.css";

// Larger than any hunt count: the picker judges a number by its shape, and the chain says whether the hunt exists.
const ANY_COUNT = 2n ** 256n - 1n;
const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
const EASE_OUT_CUBIC = [0.215, 0.61, 0.355, 1] as const;
const GLOW_FROM = "0 0 24px rgba(255, 201, 77, 0.6)";
const GLOW_TO = "0 0 24px rgba(255, 201, 77, 0)";
const SHOWN_HANDLES = 3;
const LOCK: Record<Layout, { y: number; scale: number }> = {
  desktop: { y: 4.1, scale: 2.3 },
  laptop: { y: 4.1, scale: 2.3 },
  mobile: { y: 4.1, scale: 2.3 },
};

const ICON_FACE: Record<RowStatus, "waiting" | "running" | "checked" | "failed"> = {
  waiting: "waiting",
  running: "running",
  sealed: "checked",
  choice: "checked",
  leak: "failed",
  unknown: "waiting",
};
const ICON_WORD: Record<RowStatus, string> = { waiting: "Not tried yet", running: "Trying", sealed: "Refused", choice: "Shared by the player", leak: "Opened", unknown: "No answer" };

function layoutFor(width: number): Layout {
  if (width < 1024) return "mobile";
  if (width < 1280) return "laptop";
  return "desktop";
}

/** The check screen's four-faced icon with a padlock where its tick is: a refusal is the good answer here. */
function PeekIcon({ status }: { status: RowStatus }) {
  return (
    <>
      <span className="ck-icon pk-icon" data-status={ICON_FACE[status]} data-peek={status} style={{ width: 22, height: 22 }} aria-hidden>
        <span className="ck-face ck-face-waiting" />
        <span className="ck-face ck-face-running" />
        <span className="ck-face ck-face-checked">
          <svg width={12} height={12} viewBox="0 0 12 12" fill="none">
            <path d="M3.9 5.4V4.1a2.1 2.1 0 0 1 4.2 0v1.3" stroke="#160F24" strokeWidth="1.5" strokeLinecap="round" />
            <rect x="2.6" y="5.3" width="6.8" height="5.1" rx="1.2" fill="#160F24" />
          </svg>
        </span>
        <span className="ck-face ck-face-failed">
          <svg width={11} height={11} viewBox="0 0 12 12" fill="none">
            <path d="M6 2.6v4.4M6 9.3v.1" stroke="#160F24" strokeWidth="1.9" strokeLinecap="round" />
          </svg>
        </span>
      </span>
      <span className="sr-only">{ICON_WORD[status]}</span>
    </>
  );
}

function Title({ text, verdict, leak, reduced }: { text: string; verdict: boolean; leak: boolean; reduced: boolean }) {
  const rises = verdict && !reduced;
  return (
    <div className="ck-title-stack" aria-live="polite">
      <AnimatePresence initial={false}>
        <motion.h1
          key={text}
          className="ck-title face-display"
          data-leak={leak ? "yes" : "no"}
          style={{ gridArea: "1 / 1" }}
          initial={{ opacity: 0, y: rises ? 24 : 0 }}
          animate={{
            opacity: 1,
            y: 0,
            ...(rises && !leak ? { textShadow: [GLOW_FROM, GLOW_TO] } : {}),
            transition: {
              opacity: { duration: 0.3, ease: EASE_OUT_CUBIC },
              y: { duration: rises ? 0.7 : 0, ease: EASE_OUT_EXPO },
              textShadow: { duration: 1.2, ease: "easeOut" },
            },
          }}
          exit={{ opacity: 0, transition: { duration: 0.3, ease: EASE_OUT_CUBIC } }}
        >
          {text}
        </motion.h1>
      </AnimatePresence>
    </div>
  );
}

function Row({ row }: { row: PeekRow }) {
  return (
    <li className="ck-row pk-row" data-status={row.status} data-key={row.key}>
      <PeekIcon status={row.status} />
      <div>
        <p className="ck-row-title pk-row-title">{row.title}</p>
        <p className="ck-row-detail">{row.detail}</p>
      </div>
    </li>
  );
}

function Card({ card, index, busy, reduced, onTry }: { card: PeekCard; index: number; busy: boolean; reduced: boolean; onTry: (id: CardId) => void }) {
  const more = card.secrets.length - SHOWN_HANDLES;
  const tried = card.rows.some((row) => row.status !== "waiting");
  return (
    <motion.li
      className="ck-panel pk-card"
      data-card={card.id}
      data-done={card.done ? "yes" : "no"}
      initial={{ opacity: 0, y: reduced ? 0 : 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0.2 : 0.4, delay: reduced ? 0 : index * 0.06, ease: EASE_OUT_EXPO }}
    >
      <div className="pk-card-head">
        <div>
          <h2 className="pk-card-title">{card.title}</h2>
          <p className="pk-card-blurb">{card.blurb}</p>
        </div>
        <button type="button" className="btn btn-small btn-ghost pk-try" disabled={busy} onClick={() => onTry(card.id)}>
          {tried ? "Try again" : "Try it"}
        </button>
      </div>
      <p className="pk-handles face-mono" aria-label={`What the chain stores: ${card.secrets.length} encrypted ${card.secrets.length === 1 ? "value" : "values"}`}>
        {card.secrets.slice(0, SHOWN_HANDLES).map((secret) => (
          <span key={secret.id} className="pk-handle" title={secret.handle}>
            {shortHandle(secret.handle)}
          </span>
        ))}
        {more > 0 && <span className="pk-more">{`+${more} more`}</span>}
      </p>
      <ol className="pk-rows">
        {card.rows.map((row) => (
          <Row key={row.key} row={row} />
        ))}
      </ol>
    </motion.li>
  );
}

interface PeekScreenProps {
  /** The hunt in the page's address, or null to let the page find a sealed one. */
  idParam: string | null;
  /** The visitor asked for another hunt. */
  onAsk: (huntId: bigint) => void;
  /** The visitor asked the page to find a sealed hunt itself. */
  onFind: () => void;
  /** The lab page's bar. */
  children?: ReactNode;
}

export function PeekScreen({ idParam, onAsk, onFind, children }: PeekScreenProps) {
  const { state, run, reload } = usePeek(idParam);
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [refused, setRefused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const bus = useMemo(() => new FrameBus(), []);
  const clock = useMemo(() => (reduced === null ? null : new CheckClock(reduced)), [reduced]);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    let current: Layout | null = null;
    const onResize = () => {
      const next = layoutFor(window.innerWidth);
      if (next === current) return;
      current = next;
      setLayout(next);
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (clock === null) return;
    clock.rest();
    bus.emit(clock.frame());
  }, [clock, bus]);

  useEffect(() => {
    setRefused(false);
  }, [idParam]);

  const cards = useMemo(() => (state.target === null ? [] : cardsOf(state.target, state.runs)), [state.target, state.runs]);
  const verdict = verdictOf(cards);
  const hits = refusalsOf(cards);
  const unknown = refused || state.phase === "unknown";
  const published = state.phase === "ready" && state.target !== null && state.target.chain.published;
  const nothing = state.phase === "none";
  const everything = useCallback(() => void run(cards.map((card) => card.id)), [run, cards]);
  const one = useCallback((id: CardId) => void run([id]), [run]);

  useEffect(() => {
    if (unknown) inputRef.current?.focus();
  }, [unknown]);

  const title = unknown ? "No such hunt." : nothing ? "Nothing is sealed." : published ? "Nothing to peek at." : verdict === "sealed" ? "Sealed." : verdict === "leak" ? "It leaked." : "Try to peek.";
  const subline = unknown
    ? "There is no hunt with that number."
    : nothing
      ? "Every recent hunt has been revealed and published, so nothing is sealed right now. Start a hunt, then come back and try to peek at your own treasure."
      : state.phase === "failed"
        ? "These are real attempts from your browser against the live contract on Sepolia."
        : state.target === null
          ? "Looking for a hunt that still has something sealed."
          : sublineOf(state.target);
  const huntId = unknown ? null : state.huntId;
  const treasureRevealed = state.target !== null && !published && state.target.plan.skipped.some((skip) => skip.kind === "treasure" && skip.reason === "revealed");
  const lock = layout === null ? LOCK.desktop : LOCK[layout];

  return (
    <main className="ck-root pk-root">
      <header className="ck-topbar">
        <div className="ck-topleft">
          <Link className="ck-panel ck-brand" href="/" aria-label="Soodu home">
            <Mark size={22} />
            <span className="ck-brand-word face-display">Soodu</span>
          </Link>
          <HuntPicker
            current={idParam}
            parse={(input) => parseHuntId(input, ANY_COUNT)}
            onAsk={(asked) => {
              setRefused(false);
              if (asked.toString() === idParam) reload();
              else onAsk(asked);
            }}
            onRefuse={() => setRefused(true)}
            inputRef={inputRef}
            label="Peek"
          />
        </div>
        <Link className="btn btn-small ck-play-top" href="/play" prefetch={false}>
          Play
        </Link>
      </header>

      {clock !== null && layout !== null ? (
        <CheckIsland
          bus={bus}
          clock={clock}
          layout={layout}
          reduced={reduced === true}
          label="The Soodu island under a gold padlock"
          signal={`${cards.length > 0 && !unknown}:${hits}:${verdict}`}
          ended={false}
          onReplay={() => undefined}
        >
          {/* The lock hangs only over a hunt that still has something sealed. */}
          {cards.length > 0 && !unknown && <Lock hits={hits} sealed={verdict === "sealed"} reduced={reduced === true} y={lock.y} scale={lock.scale} />}
        </CheckIsland>
      ) : (
        <div className="ck-island">
          <div className="ck-stage" aria-hidden />
        </div>
      )}

      <section className="ck-ledger" aria-label="Try to peek, attempt by attempt">
        <div className="ck-ledger-inner">
          <p className="hero-chip ck-eyebrow">
            <span className="hero-chip-dot" aria-hidden />
            {huntId === null ? "HUNT · SEPOLIA" : `HUNT #${huntId} · SEPOLIA`}
          </p>
          <Title text={title} verdict={verdict === "sealed" || verdict === "leak"} leak={verdict === "leak"} reduced={reduced === true} />
          <p className="ck-subline">{subline}</p>

          {cards.length > 0 && !unknown && (
            <>
              <p className="pk-proof">Every attempt runs in your browser, against the live contract. Nothing on this page comes from our server.</p>
              <div className="pk-go">
                <button type="button" className={`btn btn-large${verdict === "sealed" ? " btn-ghost" : ""}`} disabled={state.busy} onClick={everything}>
                  {state.busy ? "Trying" : verdict === "sealed" ? "Try everything again" : "Try everything"}
                </button>
                {state.stranger !== null && (
                  <p className="pk-stranger">
                    Your throwaway wallet: <span className="face-mono">{`${state.stranger.slice(0, 6)}…${state.stranger.slice(-4)}`}</span>. Made in this page a moment ago, empty, and gone when you close it.
                  </p>
                )}
              </div>
              <ol className="pk-cards">
                {cards.map((card, index) => (
                  <Card key={card.id} card={card} index={index} busy={state.busy} reduced={reduced === true} onTry={one} />
                ))}
              </ol>
            </>
          )}

          {verdict === "leak" && (
            <div className="ck-panel ck-notice" data-kind="relayer" role="alert">
              <p>Security failure: a sealed value of this hunt opened. Zama's access list should have refused it.</p>
            </div>
          )}
          {verdict === "sealed" && (
            <div className="ck-fair">
              <span className="ck-rule" aria-hidden />
              <p>
                Every attempt was refused by Zama's access list on Sepolia, not by this site. It is a public contract:{" "}
                <a className="ck-link" href={`${ETHERSCAN}/address/${ACL_ADDRESS}#readProxyContract`} target="_blank" rel="noopener noreferrer">
                  ask it yourself
                </a>
                .
              </p>
            </div>
          )}
          {verdict === "unknown" && (
            <div className="ck-panel ck-notice" data-kind="network" role="alert">
              <p>Some attempts did not finish. Try them again.</p>
            </div>
          )}
          {treasureRevealed && huntId !== null && !unknown && (
            <p className="pk-note">
              This hunt's treasure is already public: it was revealed after the hunt ended, as the rules say.{" "}
              <Link className="ck-link" href={`/hunt/${huntId}`} prefetch={false}>
                See the check
              </Link>
              .
            </p>
          )}
          {published && huntId !== null && (
            <div className="pk-after">
              <Link className="btn btn-large" href={`/hunt/${huntId}`} prefetch={false}>
                Check this hunt
              </Link>
              <button type="button" className="btn btn-large btn-ghost" onClick={onFind}>
                Find a sealed hunt
              </button>
            </div>
          )}
          {nothing && (
            <div className="pk-after">
              <Link className="btn btn-large" href="/play" prefetch={false}>
                Play a hunt
              </Link>
            </div>
          )}
          {state.phase === "failed" && !unknown && (
            <div className="ck-panel ck-notice" data-kind="network" role="alert">
              <p>Sepolia did not answer. Try again.</p>
              <button type="button" className="btn btn-small" onClick={reload}>
                Try again
              </button>
            </div>
          )}

          <nav className="ck-foot" aria-label="More about this page">
            <Link className="ck-foot-link" href="/hunt" prefetch={false}>
              Check a hunt
            </Link>
            <Link className="ck-foot-link" href="/play" prefetch={false}>
              Play a hunt
            </Link>
            <a className="ck-foot-link" href={`${ETHERSCAN}/address/${ACL_ADDRESS}#readProxyContract`} target="_blank" rel="noopener noreferrer">
              Zama's access list on Etherscan
            </a>
            <a className="ck-foot-link" href={`${ETHERSCAN}/address/${SOLO_HUNT_ADDRESS}`} target="_blank" rel="noopener noreferrer">
              Contract on Etherscan
            </a>
            <Link className="btn btn-small ck-play-foot" href="/play" prefetch={false}>
              Play
            </Link>
          </nav>
          <p className="ck-fine">{DISCLAIMER}</p>
        </div>
      </section>
      {children}
    </main>
  );
}
