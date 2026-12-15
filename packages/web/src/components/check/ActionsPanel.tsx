"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import type { HuntActionView, HuntActions } from "@/lib/game/huntActions";
import { StatusIcon } from "./StatusIcon";

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;
const EASE_OUT_CUBIC = [0.215, 0.61, 0.355, 1] as const;

type Kind = "reveal" | "publish";
type Face = "ask" | "working" | "failed";

const KINDS: readonly Kind[] = ["reveal", "publish"];

const TITLES: Record<Kind, string> = { reveal: "Reveal the treasure", publish: "Publish your hunt" };
const BODIES: Record<Kind, string> = {
  reveal: "Anyone may do it. One tap: we make you a guest wallet if you need one and pay the fee. It takes about 30 seconds.",
  publish: "This makes every square you dug, every clue and your prize public, so anyone can check them. It cannot be undone.",
};

export type ActionsView = HuntActionView & HuntActions;

/** Other words for the publish panel: a round's page publishes a book, not a hunt. */
export type PublishCopy = { title: string; body: string; button: string };

/** Which panel a kind gets right now, or null for none. A finished action shows none, so the panel fades out. */
function faceOf(kind: Kind, view: ActionsView): Face | null {
  switch (view.phase) {
    case "failed":
      // Both kinds share one error, so only the panel that is still on offer carries it.
      return view.error !== null && kind === (view.canReveal ? "reveal" : "publish") ? "failed" : null;
    case "signing-in":
    case "revealing":
      return kind === "reveal" ? "working" : null;
    case "publishing":
      return kind === "publish" ? "working" : null;
    case "idle":
      return (kind === "reveal" ? view.canReveal : view.canPublish) ? "ask" : null;
    case "done":
      return null;
  }
}

interface PanelProps {
  kind: Kind;
  face: Face;
  view: ActionsView;
  confirming: boolean;
  onConfirming: (next: boolean) => void;
  reduced: boolean;
  publishCopy: PublishCopy | null;
}

function Panel({ kind, face, view, confirming, onConfirming, reduced, publishCopy }: PanelProps) {
  const failed = face === "failed";
  const own = kind === "publish" ? publishCopy : null;
  const title = own?.title ?? TITLES[kind];
  return (
    <motion.section
      className="ck-panel ck-actions"
      data-face={face}
      data-kind={kind}
      role={failed ? "alert" : undefined}
      aria-label={title}
      initial={{ opacity: 0, y: reduced ? 0 : 12 }}
      animate={{ opacity: 1, y: 0, transition: { duration: 0.4, ease: EASE_OUT_EXPO } }}
      exit={{ opacity: 0, transition: { duration: 0.3, ease: EASE_OUT_CUBIC } }}
    >
      <h2 className="ck-actions-title">{failed ? (view.error?.message ?? "") : title}</h2>
      {!failed && <p className="ck-actions-body">{own?.body ?? BODIES[kind]}</p>}

      {face === "ask" && kind === "reveal" && (
        <div className="ck-actions-row">
          <button type="button" className="btn btn-large" onClick={view.reveal}>
            Reveal the treasure
          </button>
        </div>
      )}
      {face === "ask" && kind === "publish" && !confirming && (
        <div className="ck-actions-row">
          <button type="button" className="btn btn-large" onClick={() => onConfirming(true)}>
            {own?.button ?? "Publish my hunt"}
          </button>
        </div>
      )}
      {face === "ask" && kind === "publish" && confirming && (
        <div className="ck-actions-row">
          <p className="ck-actions-ask">Publish for good?</p>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              onConfirming(false);
              view.publish();
            }}
          >
            Yes, publish
          </button>
          {/* The question replaces the button that had focus; the safe answer takes it so a keyboard user is not dropped. */}
          <button type="button" className="btn btn-small btn-ghost" autoFocus onClick={() => onConfirming(false)}>
            Not now
          </button>
        </div>
      )}

      {face === "working" && (
        <>
          <div className="ck-actions-working" aria-live="polite">
            <StatusIcon status="running" size={22} />
            <p className="ck-actions-step">{view.step ?? ""}</p>
          </div>
          <p className="ck-actions-note">Your browser is sending this. Keep this page open.</p>
        </>
      )}

      {failed && (
        <div className="ck-actions-row">
          <button type="button" className="btn btn-small" onClick={view.retry}>
            Try again
          </button>
        </div>
      )}
    </motion.section>
  );
}

/**
 * The reveal and publish panels of a hunt, drawn from a HuntActionView. It holds no wallet and sends nothing:
 * whoever renders it hands in the view, so the lab can preview the player's side without a wallet.
 */
export function ActionsPanel({ view, publishCopy = null }: { view: ActionsView; publishCopy?: PublishCopy | null }) {
  const reduced = useReducedMotion() === true;
  const [confirming, setConfirming] = useState(false);
  return (
    <AnimatePresence>
      {KINDS.map((kind) => {
        const face = faceOf(kind, view);
        return face === null ? null : <Panel key={kind} kind={kind} face={face} view={view} confirming={confirming} onConfirming={setConfirming} reduced={reduced} publishCopy={publishCopy} />;
      })}
    </AnimatePresence>
  );
}
