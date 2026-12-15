"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { address as SOLO_HUNT_ADDRESS } from "@/data/abi/SoloHunt";
import { DISCLAIMER } from "@/lib/disclaimer";
import { type DetailPart, ETHERSCAN, type LedgerRow, type LedgerView } from "./model";
import { LinkIcon, StatusIcon } from "./StatusIcon";

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
const EASE_OUT_CUBIC = [0.215, 0.61, 0.355, 1] as const;
const ROW_STAGGER_S = 0.06;
const GLOW_FROM = "0 0 24px rgba(255, 201, 77, 0.6)";
const GLOW_TO = "0 0 24px rgba(255, 201, 77, 0)";

function Title({ text, verdict, reduced }: { text: string; verdict: boolean; reduced: boolean }) {
  const rises = verdict && !reduced;
  return (
    <div className="ck-title-stack" aria-live="polite">
      <AnimatePresence initial={false}>
        <motion.h1
          key={text}
          className="ck-title face-display"
          style={{ gridArea: "1 / 1" }}
          initial={{ opacity: 0, y: rises ? 24 : 0 }}
          animate={{
            opacity: 1,
            y: 0,
            ...(rises ? { textShadow: [GLOW_FROM, GLOW_TO] } : {}),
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

function Detail({ parts }: { parts: DetailPart[] }) {
  return (
    <>
      {parts.map((part, index) =>
        typeof part === "string" ? (
          part
        ) : (
          <a key={index} className="ck-link face-mono" href={part.href} target="_blank" rel="noopener noreferrer">
            {part.text}
          </a>
        ),
      )}
    </>
  );
}

function Row({ row, index, reduced }: { row: LedgerRow; index: number; reduced: boolean }) {
  const dig = row.kind === "dig";
  const rise = reduced ? 0 : dig ? 8 : 12;
  return (
    <motion.li
      className="ck-row"
      data-kind={row.kind}
      data-status={row.status}
      data-key={row.key}
      initial={{ opacity: 0, y: rise }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduced ? 0.2 : dig ? 0.22 : 0.4, delay: reduced || dig ? 0 : index * ROW_STAGGER_S, ease: EASE_OUT_EXPO }}
    >
      <StatusIcon status={row.status} size={dig ? 18 : 22} />
      <div className="ck-row-text">
        <p className="ck-row-title">{row.title}</p>
        <p className="ck-row-detail">
          <Detail parts={row.detail} />
        </p>
      </div>
      {row.tx !== null && (
        <a className="ck-tx" href={`${ETHERSCAN}/tx/${row.tx}`} target="_blank" rel="noopener noreferrer" aria-label={`${row.title}: open the transaction on Etherscan`}>
          <LinkIcon />
        </a>
      )}
      {row.seconds !== null && row.status !== "waiting" && row.status !== "running" && <span className="ck-time face-mono">{`${row.seconds.toFixed(1)} s`}</span>}
    </motion.li>
  );
}

function FooterLinks() {
  return (
    <>
      <nav className="ck-foot" aria-label="More about this check">
        <Link className="ck-foot-link" href="/#how" prefetch={false}>
          How the check works
        </Link>
        <Link className="ck-foot-link" href="/play" prefetch={false}>
          Play a hunt
        </Link>
        <Link className="ck-foot-link" href="/peek" prefetch={false}>
          Try to peek
        </Link>
        <Link className="ck-foot-link" href="/round" prefetch={false}>
          Check a round
        </Link>
        <a className="ck-foot-link" href={`${ETHERSCAN}/address/${SOLO_HUNT_ADDRESS}`} target="_blank" rel="noopener noreferrer">
          Contract on Etherscan
        </a>
        <Link className="btn btn-small ck-play-foot" href="/play" prefetch={false}>
          Play
        </Link>
      </nav>
      <p className="ck-fine">{DISCLAIMER}</p>
    </>
  );
}

interface LedgerProps {
  view: LedgerView;
  huntId: bigint | null;
  reduced: boolean;
  onRetry: () => void;
  /** The reveal and publish panels, drawn directly under the steps. */
  actions?: ReactNode;
  /** The chip above the title. A round's check names its round here. */
  eyebrow?: string;
  /** The links under the ledger. A round's check brings its own. */
  foot?: ReactNode;
}

export function Ledger({ view, huntId, reduced, onRetry, actions, eyebrow, foot }: LedgerProps) {
  const notice = view.notice;
  const retry = notice !== null && (notice.kind === "relayer" || notice.kind === "network");
  return (
    <div className="ck-ledger-inner">
      <p className="hero-chip ck-eyebrow">
        <span className="hero-chip-dot" aria-hidden />
        {eyebrow ?? (huntId === null ? "HUNT · SEPOLIA" : `HUNT #${huntId} · SEPOLIA`)}
      </p>
      <Title text={view.title.text} verdict={view.title.verdict} reduced={reduced} />
      <p className="ck-subline">{view.subline}</p>
      {view.hint !== null && <p className="ck-hint">{view.hint}</p>}

      {view.rows.length > 0 && (
        <ol className="ck-steps" data-settled={view.settled ? "yes" : "no"}>
          {view.rows.map((row, index) => (
            <Row key={row.key} row={row} index={index} reduced={reduced} />
          ))}
        </ol>
      )}

      {actions}

      {notice !== null && notice.kind === "fair" && (
        <div className="ck-fair">
          <span className="ck-rule" aria-hidden />
          <p>{notice.text}</p>
        </div>
      )}
      {notice !== null && notice.kind !== "fair" && (
        <div className="ck-panel ck-notice" data-kind={notice.kind} role={retry ? "alert" : undefined}>
          <p>{notice.text}</p>
          {retry && (
            <button type="button" className="btn btn-small" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      )}

      {foot ?? <FooterLinks />}
    </div>
  );
}
