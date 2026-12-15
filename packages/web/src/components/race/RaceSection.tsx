"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { squareName } from "@/components/play/squareName";
import { address as KMS_VERIFIER } from "@/data/abi/KMSVerifier";
import { address as ISLAND_ADDRESS } from "@/data/abi/SharedIsland";
import type { PublicValues } from "@/lib/game/island";
import type { IslandLog, RacingBook, WonRound } from "@/lib/game/islandLog";
import "@/components/hero/hero-layout.css";
import "./race.css";

const ROUNDS_SHOWN = 4;
const BOOKS_SHOWN = 5;
const SHOVELS = 6;
const ETHERSCAN = "https://sepolia.etherscan.io";
const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
/** The pot's handle is 66 characters. Sealed, it is set as three rows of this many. */
const CIPHER_ROW = 22;
const DIGITS = "0123456789";
const SETTLE_AFTER_MS = 320;
const SETTLE_EACH_MS = 140;
const SCRAMBLE_EVERY_MS = 45;

type Load = { phase: "idle" | "loading" | "ready" | "failed"; log: IslandLog | null };

/** What the page knows about one pot handle. A new book or a deposit makes a new handle, which starts sealed again. */
type Pot =
  | { handle: string; phase: "code" | "asking" | "failed" }
  | { handle: string; phase: "open"; text: string; verified: boolean };

/** Reads the island with viem loaded on demand, so the landing page carries no chain code until this section is near. */
async function loadLog(): Promise<IslandLog> {
  const [{ createPublicClient }, { sepolia }, { readIslandLog }, { chainTransport }] = await Promise.all([
    import("viem"),
    import("viem/chains"),
    import("@/lib/game/islandLog"),
    import("@/lib/game/rpc"),
  ]);
  const client = createPublicClient({ chain: sepolia, transport: chainTransport() });
  return readIslandLog(client as Parameters<typeof readIslandLog>[0], ROUNDS_SHOWN);
}

let potStore: PublicValues | null = null;

function tabStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Opens one pot. Zama's code is loaded here, on the visitor's press, and nowhere else on the landing page. The
 * answer is kept for the tab under the same key the island's own page uses, so neither asks the relayer twice.
 */
async function openPot(handle: `0x${string}`, onAsking: () => void): Promise<{ text: string; verified: boolean }> {
  const [{ publicValues }, { visitorClient, visitorSdk }, { cusdtText }] = await Promise.all([
    import("@/lib/game/island"),
    import("@/lib/game/visitor"),
    import("@/lib/game/islandLog"),
  ]);
  onAsking();
  potStore ??= publicValues({ storage: tabStorage() });
  const [opened] = await potStore.pots(visitorClient(), visitorSdk(), [handle]);
  if (opened === undefined) throw new Error("no answer for the pot");
  return { text: cusdtText(opened.value), verified: opened.verified };
}

function short(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

function Shovel({ used }: { used: boolean }) {
  return (
    <svg className="rc-shovel" data-used={used} aria-hidden width="12" height="24" viewBox="0 0 20 40" fill="none">
      <rect x="9" y="6" width="2" height="18" rx="1" />
      <rect x="5" y="3" width="10" height="3" rx="1.5" />
      <path d="M4 24h12l-1.5 11a4.5 4.5 0 0 1-9 0L4 24z" />
    </svg>
  );
}

function Shovels({ used }: { used: number }) {
  return (
    <span className="rc-shovels" aria-hidden>
      {Array.from({ length: SHOVELS }, (_, index) => (
        <Shovel key={index} used={index < used} />
      ))}
    </span>
  );
}

/** The pot's one big line: the encrypted handle while it is sealed, the amount once Zama has opened it. */
function PotLine({ cipher, text, opening, reduced }: { cipher: string | null; text: string | null; opening: boolean; reduced: boolean }) {
  const node = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = node.current;
    if (!element || text === null) return;
    if (reduced) {
      element.textContent = text;
      return;
    }
    // The digits settle left to right, so the amount is read as it arrives.
    const start = performance.now();
    let frame = 0;
    let lastBeat = -1;
    const tick = () => {
      const elapsed = performance.now() - start;
      const settled = Math.max(0, Math.floor((elapsed - SETTLE_AFTER_MS) / SETTLE_EACH_MS) + 1);
      const beat = Math.floor(elapsed / SCRAMBLE_EVERY_MS);
      if (beat !== lastBeat) {
        lastBeat = beat;
        element.textContent = [...text].map((char, index) => (index < settled || !DIGITS.includes(char) ? char : DIGITS[Math.floor(Math.random() * DIGITS.length)])).join("");
      }
      if (settled < text.length) frame = requestAnimationFrame(tick);
      else element.textContent = text;
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [text, reduced]);

  if (text === null) {
    const rows = cipher === null ? [] : [0, 1, 2].map((row) => cipher.slice(row * CIPHER_ROW, (row + 1) * CIPHER_ROW));
    return (
      <p className="rc-pot-line" data-mode={opening ? "opening" : "sealed"}>
        <span className="sr-only">The pot is sealed on Sepolia.</span>
        <span className="rc-pot-cipher face-mono" aria-hidden>
          {rows.map((row, index) => (
            <span key={index}>{row}</span>
          ))}
        </span>
      </p>
    );
  }
  return (
    <p className="rc-pot-line" data-mode="open" style={{ "--chars": text.length } as React.CSSProperties}>
      <span ref={node} className="rc-pot-number face-display" aria-hidden />
      <span className="rc-pot-unit face-display" aria-hidden>
        cUSDT
      </span>
    </p>
  );
}

function Lane({ book, index, reduced }: { book: RacingBook; index: number; reduced: boolean }) {
  return (
    <motion.li
      className="rc-lane"
      initial={{ opacity: 0, y: reduced ? 0 : 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0.2 : 0.4, delay: reduced ? 0 : index * 0.05, ease: EASE_OUT_EXPO }}
    >
      <span className="rc-lane-id face-display">{`#${book.bookId}`}</span>
      <Shovels used={book.digs} />
      <span className="rc-lane-meta face-mono">
        {`${book.digs} of ${SHOVELS} dug`}
        <span className="rc-wide">{` · ${short(book.player)}`}</span>
      </span>
    </motion.li>
  );
}

function Past({ round, index, reduced }: { round: WonRound; index: number; reduced: boolean }) {
  const id = round.roundId.toString();
  const revealed = round.treasure !== null;
  return (
    <motion.li
      className="rc-past-row"
      initial={{ opacity: 0, y: reduced ? 0 : 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0.2 : 0.4, delay: reduced ? 0 : index * 0.05, ease: EASE_OUT_EXPO }}
    >
      <span className="rc-past-id face-display">{`#${id}`}</span>
      <span className="rc-past-what">
        <span className="rc-past-line">
          {revealed ? (
            <>
              {`Book ${round.winningBook} found it at `}
              <strong className="face-display">{squareName(round.treasure!)}</strong>
            </>
          ) : (
            `Book ${round.winningBook} found it. Still sealed.`
          )}
        </span>
        <span className="rc-past-meta face-mono">
          {plural(round.books, "book raced", "books raced")}
          <span className="rc-wide">{` · ${short(round.winner)}`}</span>
        </span>
      </span>
      <Link className="rc-link" href={`/round/${id}`} prefetch={false} aria-label={revealed ? `Check round ${id}` : `Look at round ${id}`}>
        {revealed ? "Check" : "Look"}
      </Link>
    </motion.li>
  );
}

/**
 * The landing page's island section. The round, its books and the rounds already won are read from the island
 * contract in the visitor's browser when the section comes near. The pot stays as the chain holds it, an encrypted
 * number, until the visitor presses to have Zama open it.
 */
export function RaceSection() {
  const root = useRef<HTMLElement>(null);
  const [load, setLoad] = useState<Load>({ phase: "idle", log: null });
  const [pot, setPot] = useState<Pot | null>(null);
  const [reduced, setReduced] = useState(false);
  const started = useRef(false);

  const read = useCallback(() => {
    setLoad((prev) => ({ phase: "loading", log: prev.log }));
    loadLog().then(
      (log) => setLoad({ phase: "ready", log }),
      (error: unknown) => {
        console.warn(`[race] the island could not be read: ${error instanceof Error ? error.name : "unknown"}`);
        setLoad((prev) => ({ phase: "failed", log: prev.log }));
      },
    );
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (started.current || !entries.some((entry) => entry.isIntersecting)) return;
        started.current = true;
        observer.disconnect();
        read();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [read]);

  const log = load.log;
  const open = log?.open ?? null;
  const handle = open?.pot ?? null;
  // An answer belongs to one handle. When a book or a deposit has moved the pot, the old answer is not shown.
  const mine = pot !== null && pot.handle === handle ? pot : null;

  const press = useCallback(() => {
    if (handle === null) return;
    setPot({ handle, phase: "code" });
    openPot(handle, () => setPot((prev) => (prev?.handle === handle && prev.phase === "code" ? { handle, phase: "asking" } : prev))).then(
      ({ text, verified }) => setPot((prev) => (prev?.handle === handle ? { handle, phase: "open", text, verified } : prev)),
      (error: unknown) => {
        console.warn(`[race] the pot did not open: ${error instanceof Error ? error.name : "unknown"}`);
        setPot((prev) => (prev?.handle === handle ? { handle, phase: "failed" } : prev));
      },
    );
  }, [handle]);

  const rise = reduced ? 0 : 24;
  const opening = mine?.phase === "code" || mine?.phase === "asking";
  const amount = mine?.phase === "open" ? mine.text : null;
  const books = open?.books ?? [];
  const hidden = Math.max(0, books.length - BOOKS_SHOWN);
  const chip = open !== null ? `ROUND ${open.roundId} · OPEN NOW` : log !== null ? "BETWEEN ROUNDS" : "THE SHARED ISLAND";

  return (
    <section ref={root} id="island" className="rc-root" data-pot={amount !== null ? "open" : "sealed"} aria-labelledby="race-title">
      <div className="rc-marks" aria-hidden />
      <div className="rc-glow" aria-hidden />
      <div className="rc-grid">
        <motion.div
          className="rc-pitch"
          initial={{ opacity: 0, y: rise }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: reduced ? 0.2 : 0.7, ease: EASE_OUT_EXPO }}
        >
          <p className="hero-chip">
            <span className="hero-chip-dot" aria-hidden />
            {chip}
          </p>
          <h2 id="race-title" className="rc-title face-display">
            <span className="rc-title-line">One treasure.</span> <span className="rc-title-line">Everybody digs.</span>{" "}
            <span className="rc-title-line rc-title-gold">First one wins.</span>
          </h2>
          <p className="rc-body">
            The shared island is a race. Everybody hunts the same hidden square, and each clue opens only for the player who dug for it. Rivals can
            see that you dug. They cannot see where, or what the island told you.
          </p>
          <div className="rc-buttons">
            <Link className="btn btn-large" href="/island" prefetch={false}>
              Race for the pot
            </Link>
            <Link className="btn btn-large btn-ghost" href={log?.featured != null ? `/round/${log.featured}` : "/round"} prefetch={false}>
              {log?.featured != null ? `Check round ${log.featured}` : "Check a round"}
            </Link>
          </div>
          <ul className="rc-sources">
            <li>
              <a href={`${ETHERSCAN}/address/${ISLAND_ADDRESS}#code`} target="_blank" rel="noopener noreferrer">
                <span className="rc-source-name">The island contract, source verified</span>
                <span className="face-mono">{`${short(ISLAND_ADDRESS)} ↗`}</span>
              </a>
            </li>
            <li>
              <Link href="/docs/the-shared-island" prefetch={false}>
                <span className="rc-source-name">How a round works, and what stays sealed</span>
                <span className="face-mono">docs →</span>
              </Link>
            </li>
          </ul>
        </motion.div>

        <motion.div
          className="rc-pot"
          initial={{ opacity: 0, y: rise }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: reduced ? 0.2 : 0.7, delay: reduced ? 0 : 0.08, ease: EASE_OUT_EXPO }}
        >
          <p className="rc-pot-label face-mono">{open !== null ? `THE POT · ROUND ${open.roundId}` : "THE POT"}</p>
          {open !== null ? (
            <PotLine cipher={handle} text={amount} opening={opening} reduced={reduced} />
          ) : log !== null ? (
            <p className="rc-pot-none face-display">No round is open</p>
          ) : (
            <p className="rc-pot-line" data-mode="loading" aria-hidden>
              <span className="rc-bone rc-bone-pot" />
            </p>
          )}
          <p className="sr-only" role="status">
            {amount !== null ? `The pot of round ${open?.roundId} holds ${amount} cUSDT.` : ""}
          </p>
          <div className="rc-pot-foot">
            {open !== null && mine === null && (
              <>
                <button type="button" className="btn btn-large rc-open" onClick={press}>
                  Open the pot
                </button>
                <p className="rc-pot-note">
                  That line is the pot as Sepolia holds it: an encrypted number that anyone may open. Press, and Zama&apos;s key holders open it for
                  your browser, which then checks their signatures.
                </p>
              </>
            )}
            {opening && (
              <>
                <button type="button" className="btn btn-large rc-open" disabled>
                  <span className="rc-spinner" aria-hidden />
                  Opening
                </button>
                <p className="rc-pot-note" role="status">
                  {mine?.phase === "code"
                    ? "Loading Zama's code. A few seconds, the first time."
                    : "Asking Zama's key holders to open it, then checking their signatures on Sepolia. About ten seconds."}
                </p>
              </>
            )}
            {mine?.phase === "open" && mine.verified && (
              <p className="rc-pot-note rc-pot-passed">
                <span className="rc-tick" aria-hidden />
                Opened by Zama&apos;s key holders. Your browser checked their signatures with{" "}
                <a href={`${ETHERSCAN}/address/${KMS_VERIFIER}#readProxyContract`} target="_blank" rel="noopener noreferrer">
                  Zama&apos;s verifier on Sepolia
                </a>
                . It goes to the first counted dig on the treasure.
              </p>
            )}
            {mine?.phase === "open" && !mine.verified && (
              <p className="rc-pot-note" role="alert">
                Zama answered, but the signatures did not pass the check. Do not rely on this number.
              </p>
            )}
            {mine?.phase === "failed" && (
              <>
                <button type="button" className="btn btn-large rc-open" onClick={press}>
                  Try again
                </button>
                <p className="rc-pot-note" role="alert">
                  Zama did not answer. The pot is untouched: it is still on Sepolia, still sealed.
                </p>
              </>
            )}
            {log !== null && open === null && (
              <p className="rc-pot-note">The last round was won while new rounds were paused. The next one opens when the pause ends.</p>
            )}
            {log === null && load.phase !== "failed" && <p className="rc-pot-note">Reading the island on Sepolia, in your browser.</p>}
          </div>
        </motion.div>

        <motion.div
          className="rc-panel rc-board"
          initial={{ opacity: 0, y: rise }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: reduced ? 0.2 : 0.7, ease: EASE_OUT_EXPO }}
          aria-busy={load.phase === "loading"}
        >
          <div className="rc-panel-head">
            <h3 className="rc-panel-title face-display">The race, as everyone sees it</h3>
            {open !== null && <p className="rc-panel-count face-mono">{`${plural(books.length, "book", "books")} · ${plural(open.digs, "dig", "digs")}`}</p>}
          </div>

          {open !== null && (
            <ol className="rc-lanes" aria-label={`The books of round ${open.roundId}, newest first`}>
              {books.slice(0, BOOKS_SHOWN).map((book, index) => (
                <Lane key={book.bookId} book={book} index={index} reduced={reduced} />
              ))}
              <li className="rc-lane rc-lane-yours">
                <Link href="/island" prefetch={false}>
                  <span className="rc-lane-id face-display">+</span>
                  <Shovels used={0} />
                  <span className="rc-lane-meta">
                    <strong>{books.length === 0 ? "No book yet. Yours would be the first." : "Your book goes here."}</strong>
                    <span className="rc-wide"> Six shovels for 5 cUSDT.</span>
                  </span>
                  <span className="rc-lane-go">Buy in</span>
                </Link>
              </li>
            </ol>
          )}
          {hidden > 0 && <p className="rc-more">{`and ${plural(hidden, "more book", "more books")} in this round`}</p>}
          {log !== null && open === null && <p className="rc-empty">No round is open right now, so nobody is digging.</p>}
          {log === null && load.phase !== "failed" && (
            <ol className="rc-lanes" aria-hidden>
              {Array.from({ length: 2 }, (_, index) => (
                <li key={index} className="rc-lane rc-skeleton">
                  <span className="rc-bone rc-bone-id" />
                  <span className="rc-bone rc-bone-wide" />
                </li>
              ))}
            </ol>
          )}
          {load.phase === "failed" && (
            <div className="rc-failed" role="alert">
              <p>Sepolia did not answer.</p>
              <button type="button" className="btn btn-small" onClick={read}>
                Try again
              </button>
            </div>
          )}

          <p className="rc-legend">
            <Shovel used />
            <span>A filled shovel is a dig. Where it landed and what it found stay sealed, from this page and from every other player.</span>
          </p>
        </motion.div>

        <motion.div
          className="rc-panel rc-past"
          initial={{ opacity: 0, y: rise }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: reduced ? 0.2 : 0.7, delay: reduced ? 0 : 0.1, ease: EASE_OUT_EXPO }}
          aria-busy={load.phase === "loading"}
        >
          <div className="rc-panel-head">
            <h3 className="rc-panel-title face-display">Rounds already won</h3>
            {log !== null && <p className="rc-panel-count face-mono">{plural(log.won, "round", "rounds")}</p>}
          </div>

          {log !== null && log.rounds.length > 0 && (
            <ol className="rc-past-rows" aria-label="The newest won rounds, newest first">
              {log.rounds.map((round, index) => (
                <Past key={round.roundId.toString()} round={round} index={index} reduced={reduced} />
              ))}
            </ol>
          )}
          {log !== null && log.won === 0 && <p className="rc-empty">No round has been won yet. The first pot is still out there.</p>}
          {log === null && load.phase !== "failed" && (
            <ol className="rc-past-rows" aria-hidden>
              {Array.from({ length: ROUNDS_SHOWN }, (_, index) => (
                <li key={index} className="rc-past-row rc-skeleton">
                  <span className="rc-bone rc-bone-id" />
                  <span className="rc-bone rc-bone-wide" />
                  <span className="rc-bone rc-bone-link" />
                </li>
              ))}
            </ol>
          )}

          {log !== null && log.won > 0 && (
            <p className="rc-outside">
              {log.outside === 0 ? (
                <>
                  Every round so far was won by one of our own wallets, playing while building. No outside winner yet.{" "}
                  <Link href="/island" prefetch={false}>
                    Be the first
                  </Link>
                  .
                </>
              ) : (
                <>
                  <strong className="face-display">{log.outside.toLocaleString("en-US")}</strong>{" "}
                  {log.outside === 1 ? "round won by a player outside the team." : "rounds won by players outside the team."}
                </>
              )}
            </p>
          )}

          <p className="rc-foot">
            {log === null ? (
              load.phase === "failed" ? (
                "Nothing is shown, because nothing could be read."
              ) : (
                "Reading the island contract on Sepolia, in your browser."
              )
            ) : (
              <>
                Read from the island contract in your browser, at Sepolia block{" "}
                <a className="face-mono" href={`${ETHERSCAN}/block/${log.block}`} target="_blank" rel="noopener noreferrer">
                  {log.block.toLocaleString("en-US")}
                </a>
                .{" "}
                <button type="button" className="rc-again" onClick={read} disabled={load.phase === "loading"}>
                  {load.phase === "loading" ? "Reading" : "Read again"}
                </button>
              </>
            )}
          </p>
        </motion.div>
      </div>
    </section>
  );
}
