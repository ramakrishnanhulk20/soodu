"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { address as SOLO_HUNT_ADDRESS } from "@/data/abi/SoloHunt";
import { addresses as zamaHosts } from "@/data/abi/ZamaHost";
import type { HuntLog, HuntStatus } from "@/lib/game/huntLog";
import "@/components/hero/hero-layout.css";
import "./verify.css";

const SHOWN = 8;
const COUNT_MS = 700;
const ETHERSCAN = "https://sepolia.etherscan.io";
const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;

const STATUS_WORD: Record<HuntStatus, string> = {
  published: "Published",
  revealed: "Treasure revealed",
  sealed: "Sealed",
  open: "Open",
};
// A phone row has room for one word.
const STATUS_SHORT: Record<HuntStatus, string> = { ...STATUS_WORD, revealed: "Revealed" };

type Load = { phase: "idle" | "loading" | "ready" | "failed"; log: HuntLog | null };

/** Reads the log with viem loaded on demand, so the landing page carries no chain code until this section is near. */
async function loadLog(): Promise<HuntLog> {
  const [{ createPublicClient }, { sepolia }, { readHuntLog }, { chainTransport }] = await Promise.all([
    import("viem"),
    import("viem/chains"),
    import("@/lib/game/huntLog"),
    import("@/lib/game/rpc"),
  ]);
  const client = createPublicClient({ chain: sepolia, transport: chainTransport() });
  return readHuntLog(client as Parameters<typeof readHuntLog>[0], SHOWN);
}

function short(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function easeOutExpo(x: number): number {
  return x >= 1 ? 1 : 1 - 2 ** (-10 * x);
}

/** A number that counts up from zero the first time it has a value, and jumps when motion is reduced. */
function Count({ value, reduced }: { value: number | null; reduced: boolean }) {
  const node = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = node.current;
    if (!element || value === null) return;
    if (reduced) {
      element.textContent = String(value);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = () => {
      const progress = Math.min(1, (performance.now() - start) / COUNT_MS);
      element.textContent = String(Math.round(value * easeOutExpo(progress)));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [value, reduced]);
  return (
    <span ref={node} className="vf-count-number face-display">
      {value ?? 0}
    </span>
  );
}

function Row({ row, index, reduced }: { row: HuntLog["rows"][number]; index: number; reduced: boolean }) {
  const id = row.huntId.toString();
  const check = row.status === "published" || row.status === "revealed";
  const peek = row.status !== "published";
  return (
    <motion.li
      className="vf-row"
      data-status={row.status}
      initial={{ opacity: 0, y: reduced ? 0 : 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0.2 : 0.4, delay: reduced ? 0 : index * 0.05, ease: EASE_OUT_EXPO }}
    >
      <span className="vf-id face-display">{`#${id}`}</span>
      <span className="vf-what">
        <span className="vf-chip" data-status={row.status}>
          <span className="vf-dot" aria-hidden />
          <span className="vf-wide">{STATUS_WORD[row.status]}</span>
          <span className="vf-narrow">{STATUS_SHORT[row.status]}</span>
        </span>
        <span className="vf-meta face-mono">
          {`${row.digs} ${row.digs === 1 ? "dig" : "digs"}`}
          <span className="vf-wide">{` · ${short(row.player)}`}</span>
        </span>
      </span>
      <span className="vf-actions">
        {check && (
          <Link className="vf-link" data-kind="check" href={`/hunt/${id}`} prefetch={false} aria-label={`Check hunt ${id}`}>
            Check
          </Link>
        )}
        {peek && (
          <Link className="vf-link" data-kind="peek" href={`/peek/${id}`} prefetch={false} aria-label={`Try to peek at hunt ${id}`}>
            Peek
          </Link>
        )}
      </span>
    </motion.li>
  );
}

/**
 * The landing page's proof section. Its numbers and rows are read from the game contract in the visitor's browser
 * when the section comes near, and every row leads to the page that checks that hunt or tries to read it.
 */
export function VerifySection() {
  const root = useRef<HTMLElement>(null);
  const [load, setLoad] = useState<Load>({ phase: "idle", log: null });
  const [reduced, setReduced] = useState(false);
  const started = useRef(false);

  const read = useCallback(() => {
    setLoad((prev) => ({ phase: "loading", log: prev.log }));
    loadLog().then(
      (log) => setLoad({ phase: "ready", log }),
      (error: unknown) => {
        console.warn(`[verify] the hunt log could not be read: ${error instanceof Error ? error.name : "unknown"}`);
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
  const rise = reduced ? 0 : 24;

  return (
    <section ref={root} id="verify" className="vf-root" aria-labelledby="verify-title">
      <div className="vf-glow" aria-hidden />
      <div className="vf-grid">
        <motion.div
          className="vf-pitch"
          initial={{ opacity: 0, y: rise }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: reduced ? 0.2 : 0.7, ease: EASE_OUT_EXPO }}
        >
          <p className="hero-chip">
            <span className="hero-chip-dot" aria-hidden />
            LIVE FROM SEPOLIA
          </p>
          <h2 id="verify-title" className="vf-title face-display">
            <span className="vf-title-line">Don&apos;t</span> <span className="vf-title-line">trust us.</span> <span className="vf-title-line vf-title-gold">Check.</span>
          </h2>
          <p className="vf-body">
            Every hunt is on Sepolia. Pick one, and your own browser checks each clue against the game&apos;s own rule. Or pick one that is still
            sealed, and try to read it.
          </p>
          <div className="vf-buttons">
            <Link className="btn btn-large" href={log?.featured != null ? `/hunt/${log.featured}` : "/hunt"} prefetch={false}>
              Check a hunt
            </Link>
            <Link className="btn btn-large btn-ghost" href="/peek" prefetch={false}>
              Try to peek
            </Link>
          </div>
          <ul className="vf-sources">
            <li>
              <a href={`${ETHERSCAN}/address/${SOLO_HUNT_ADDRESS}#code`} target="_blank" rel="noopener noreferrer">
                <span className="vf-source-name">The game contract, source verified</span>
                <span className="face-mono">{`${short(SOLO_HUNT_ADDRESS)} ↗`}</span>
              </a>
            </li>
            <li>
              <a href={`${ETHERSCAN}/address/${zamaHosts.ACL}#readProxyContract`} target="_blank" rel="noopener noreferrer">
                <span className="vf-source-name">Zama&apos;s access list, which says who may open what</span>
                <span className="face-mono">{`${short(zamaHosts.ACL)} ↗`}</span>
              </a>
            </li>
          </ul>
        </motion.div>

        <motion.div
          className="vf-log"
          initial={{ opacity: 0, y: rise }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: reduced ? 0.2 : 0.7, delay: reduced ? 0 : 0.1, ease: EASE_OUT_EXPO }}
          aria-busy={load.phase === "loading"}
        >
          <dl className="vf-counts">
            <div className="vf-count">
              <dd>
                <Count value={log?.total ?? null} reduced={reduced} />
              </dd>
              <dt>hunts so far</dt>
            </div>
            <div className="vf-count">
              <dd>
                <Count value={log?.published ?? null} reduced={reduced} />
              </dd>
              <dt>published, open to check</dt>
            </div>
            <div className="vf-count">
              <dd>
                <Count value={log?.sealed ?? null} reduced={reduced} />
              </dd>
              <dt>with something still sealed</dt>
            </div>
          </dl>

          {log !== null && log.total > 0 && (
            <p className="vf-outside">
              {log.outside === 0 ? (
                <>
                  Every hunt so far is one of ours, played while building. No outside player yet.{" "}
                  <Link href="/play" prefetch={false}>
                    Be the first
                  </Link>
                  .
                </>
              ) : (
                <>
                  <strong className="face-display">{log.outside.toLocaleString("en-US")}</strong>{" "}
                  {log.outside === 1 ? "hunt finished by a player outside the team." : "hunts finished by players outside the team."}
                </>
              )}
            </p>
          )}

          {log !== null && log.rows.length > 0 && (
            <ol className="vf-rows" aria-label="The newest hunts, newest first">
              {log.rows.map((row, index) => (
                <Row key={row.huntId.toString()} row={row} index={index} reduced={reduced} />
              ))}
            </ol>
          )}
          {log !== null && log.rows.length === 0 && <p className="vf-empty">No hunt has been played yet. Be the first.</p>}
          {log === null && load.phase !== "failed" && (
            <ol className="vf-rows" aria-hidden>
              {Array.from({ length: SHOWN }, (_, index) => (
                <li key={index} className="vf-row vf-skeleton">
                  <span className="vf-bone vf-bone-id" />
                  <span className="vf-bone vf-bone-wide" />
                  <span className="vf-bone vf-bone-link" />
                </li>
              ))}
            </ol>
          )}
          {load.phase === "failed" && (
            <div className="vf-failed" role="alert">
              <p>Sepolia did not answer.</p>
              <button type="button" className="btn btn-small" onClick={read}>
                Try again
              </button>
            </div>
          )}

          <p className="vf-foot">
            {log === null ? (
              "Reading the game contract on Sepolia, in your browser."
            ) : (
              <>
                Read from the game contract in your browser, at Sepolia block{" "}
                <a className="face-mono" href={`${ETHERSCAN}/block/${log.block}`} target="_blank" rel="noopener noreferrer">
                  {log.block.toLocaleString("en-US")}
                </a>
                .{" "}
                <button type="button" className="vf-again" onClick={read} disabled={load.phase === "loading"}>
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
