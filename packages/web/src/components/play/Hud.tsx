"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { Hex } from "viem";
import { Mark } from "@/components/hero/Mark";
import { easeOutExpo } from "@/lib/ease";
import { formatCusdt, type DigView, type GameActions, type GameView, SHOVELS, UNPAID_CLUE } from "@/lib/game/machine";
import { PRIZES, SQUARES } from "@/lib/heat";
import { ChainToggle, type ChainChoice } from "./ChainToggle";
import { CHAIN_VIEW, CLUE_WORDS, heatHex, PRIZE_LABELS } from "./copy";
import { CoinIcon, PadlockIcon, SealIcon, ShovelIcon } from "./Icons";
import { atStake, isPadding } from "./flight";
import { squareName } from "./squareName";
import { StageClock, StageRing } from "./StageRing";

const COUNT_MS = 600;
const SOON_BLOCKS = 10;
const BLOCK_SECONDS = 12;
const HEX = "0123456789abcdef";
const SCRAMBLE_MS = 500;
const SETTLE_STEP_MS = 25;
const SCRAMBLED_CHARS = 8;
const SETTLED_MS = SCRAMBLE_MS + SCRAMBLED_CHARS * SETTLE_STEP_MS;

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

/** The hunt chip's words, or null when there is no live hunt. */
export function huntChipText(view: GameView): { text: string; soon: boolean } | null {
  const hunt = view.hunt;
  if (hunt === null || view.phase === "finished" || view.phase === "ready" || view.phase === "starting") return null;
  if (hunt.blocksLeft < SOON_BLOCKS) return { text: `Hunt #${hunt.id} · under 2 min left`, soon: true };
  return { text: `Hunt #${hunt.id} · ${Math.ceil((hunt.blocksLeft * BLOCK_SECONDS) / 60)} min to dig`, soon: false };
}

export function TopLeft({ view, choice, onChoice }: { view: GameView; choice: ChainChoice; onChoice: (next: ChainChoice) => void }) {
  const chip = huntChipText(view);
  return (
    <div className="pl-topleft">
      <Link className="pl-panel pl-brand" href="/" aria-label="Soodu home">
        <Mark size={22} />
        <span className="pl-brand-word face-display">Soodu</span>
      </Link>
      {chip !== null && (
        <p className="pl-panel pl-chip" data-soon={chip.soon ? "yes" : "no"}>
          {chip.text}
        </p>
      )}
      {view.hunt !== null && (
        <div className="pl-chain-slot">
          <ChainToggle value={choice} onChange={onChoice} where="top" />
        </div>
      )}
    </div>
  );
}

export function BalanceChip({ view, actions }: { view: GameView; actions: GameActions }) {
  if (view.player === null) return null;
  return (
    <div className="pl-panel pl-chip pl-balance">
      {view.balance === null ? (
        <>
          <span className="pl-balance-sealed">
            <PadlockIcon size={14} />
            Balance sealed
          </span>
          <button type="button" className="pl-text-button" onClick={actions.showPrivate}>
            Show
          </button>
        </>
      ) : (
        <span className="pl-balance-open">
          <CoinIcon size={16} />
          <span className="face-display pl-balance-number">{`${formatCusdt(view.balance)} cUSDT`}</span>
        </span>
      )}
    </div>
  );
}

export function PlayerChip({ view, actions, where }: { view: GameView; actions: GameActions; where: "top" | "sheet" }) {
  if (view.player === null) return null;
  return (
    <div className={`pl-panel pl-chip pl-player pl-player-${where}`}>
      {view.isGuest ? (
        <>
          <span className="pl-player-name">Guest</span>
          <button type="button" className="pl-text-button pl-text-gold" onClick={actions.signIn}>
            Keep my wallet
          </button>
        </>
      ) : (
        <>
          <span className="face-mono pl-player-address">{shortAddress(view.player)}</span>
          <button type="button" className="pl-text-button" onClick={actions.signOut}>
            Sign out
          </button>
        </>
      )}
    </div>
  );
}

/** What the chain holds for one dig. Handles are null until the engine has seen the dig land. */
type ChainFacts = { squareHandle: Hex | null; clueHandle: Hex | null; txHash: Hex | null };

type Slot =
  | { kind: "unused"; number: number }
  | { kind: "next"; number: number }
  | { kind: "progress"; number: number; chain: ChainFacts }
  | { kind: "done"; number: number; name: string; clue: number | null; padding: boolean; chain: ChainFacts };

function slotsOf(view: GameView): Slot[] {
  const hunt = view.hunt;
  const stake = atStake(view);
  // Only the shovel the player is about to choose with gets the gold border; a dig in flight has its ring instead.
  const picking = stake !== null && !stake.found && (view.phase === "digging" || view.phase === "needs-square");
  return Array.from({ length: SHOVELS }, (_, i): Slot => {
    const number = i + 1;
    const dig: DigView | undefined = hunt?.digs.find((entry) => entry.index === i);
    if (hunt === null) return { kind: "unused", number };
    if (dig === undefined) return picking && stake.index === i ? { kind: "next", number } : { kind: "unused", number };
    const chain: ChainFacts = { squareHandle: dig.squareHandle, clueHandle: dig.clueHandle, txHash: dig.txHash };
    if (dig.clue === null && dig.status !== "sealed") return { kind: "progress", number, chain };
    return {
      kind: "done",
      number,
      name: dig.square === null ? "?" : squareName(dig.square),
      clue: dig.clue,
      padding: isPadding(hunt.digs, dig),
      chain,
    };
  });
}

function shortHandle(handle: Hex): string {
  return `${handle.slice(2, 6)}…`;
}

// While a slot is new its characters flicker, then they lock to the real handle one by one from the left, the way the
// hero's chain card does it. With reduced motion the real text is simply there.
function ChainHandles({ squareHandle, clueHandle, reduced }: { squareHandle: Hex; clueHandle: Hex; reduced: boolean }) {
  const upper = useRef<HTMLSpanElement>(null);
  const lower = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const top = upper.current;
    const bottom = lower.current;
    if (!top || !bottom || reduced) return;
    const real = squareHandle.slice(2, 6) + clueHandle.slice(2, 6);
    const start = performance.now();
    let frame = 0;
    const tick = () => {
      const age = performance.now() - start;
      let mixed = "";
      for (let i = 0; i < real.length; i++) mixed += age >= SCRAMBLE_MS + i * SETTLE_STEP_MS ? real[i] : HEX[Math.floor(Math.random() * 16)];
      top.textContent = `${mixed.slice(0, 4)}…`;
      bottom.textContent = `${mixed.slice(4)}…`;
      if (age < SETTLED_MS) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [squareHandle, clueHandle, reduced]);

  return (
    <>
      <span ref={upper} className="pl-slot-handle">
        {shortHandle(squareHandle)}
      </span>
      <span ref={lower} className="pl-slot-handle">
        {shortHandle(clueHandle)}
      </span>
    </>
  );
}

function ChainSlot({ slot, reduced }: { slot: Slot & { kind: "progress" | "done" }; reduced: boolean }) {
  const { squareHandle, clueHandle, txHash } = slot.chain;
  const known = squareHandle !== null && clueHandle !== null;
  // The long word has room on a desktop. In the narrow slots of the sheet the ellipsis would not fit.
  const body = known ? (
    <ChainHandles squareHandle={squareHandle} clueHandle={clueHandle} reduced={reduced} />
  ) : (
    <>
      <span className="pl-slot-handle pl-slot-sealing pl-sealing-wide">{CHAIN_VIEW.sealing}</span>
      <span className="pl-slot-handle pl-slot-sealing pl-sealing-narrow">{CHAIN_VIEW.sealingShort}</span>
    </>
  );
  const padding = slot.kind === "done" && slot.padding;
  return (
    <li
      className="pl-slot pl-slot-chain"
      data-kind={slot.kind}
      data-padding={padding ? "yes" : "no"}
      title={known ? `${squareHandle}\n${clueHandle}` : undefined}
      aria-label={txHash === null ? `Dig ${slot.number}` : undefined}
    >
      {padding && (
        <span className="pl-slot-seal">
          <SealIcon size={12} />
        </span>
      )}
      {txHash === null ? (
        <span className="pl-slot-link">{body}</span>
      ) : (
        <a className="pl-slot-link" href={`https://sepolia.etherscan.io/tx/${txHash}`} target="_blank" rel="noopener noreferrer" aria-label={`Dig ${slot.number} on Etherscan`}>
          {body}
        </a>
      )}
    </li>
  );
}

function RackSlot({ slot, clock, chain, reduced, prizes }: { slot: Slot; clock: StageClock; chain: boolean; reduced: boolean; prizes: boolean }) {
  if (chain && (slot.kind === "progress" || slot.kind === "done")) return <ChainSlot slot={slot} reduced={reduced} />;
  if (slot.kind === "progress") {
    return (
      <li className="pl-slot" data-kind="progress" aria-label={`Dig ${slot.number}, in progress`}>
        <StageRing clock={clock} size={36} />
        <span className="pl-slot-number">{slot.number}</span>
      </li>
    );
  }
  if (slot.kind === "done") {
    const unpaid = slot.clue === UNPAID_CLUE || slot.clue === null;
    const colour = unpaid ? "#B9A8D6" : heatHex(slot.clue ?? 0);
    const word = unpaid ? "?" : CLUE_WORDS[slot.clue ?? 0];
    return (
      <li className="pl-slot" data-kind="done" data-padding={slot.padding ? "yes" : "no"} aria-label={`Dig ${slot.number}, ${slot.name}, ${word}`}>
        {slot.padding && (
          <span className="pl-slot-seal">
            <SealIcon size={12} />
          </span>
        )}
        <span className="face-display pl-slot-name">{slot.name}</span>
        {!unpaid && <span className="pl-slot-dot" style={{ background: colour }} />}
        <span className="pl-slot-word" style={{ color: colour }}>
          {word}
        </span>
      </li>
    );
  }
  return (
    <li className="pl-slot" data-kind={slot.kind} aria-label={prizes ? `Dig ${slot.number}, prize ${PRIZES[slot.number - 1]}` : `Shovel ${slot.number}`}>
      <ShovelIcon size={40} />
      <span className="pl-slot-number">{slot.number}</span>
      {prizes && <span className="pl-slot-prize">{PRIZES[slot.number - 1]}</span>}
    </li>
  );
}

/** The six shovels of one hunt, or of one book on the island, where a dig has no prize of its own so the slots show none. */
export function Rack({ view, clock, chain, reduced, prizes = true }: { view: GameView; clock: StageClock; chain: boolean; reduced: boolean; prizes?: boolean }) {
  const slots = slotsOf(view);
  return (
    <ol className="pl-panel pl-rack" aria-label="Your six shovels">
      {slots.map((slot) => (
        <RackSlot key={slot.number} slot={slot} clock={clock} chain={chain} reduced={reduced} prizes={prizes} />
      ))}
    </ol>
  );
}

export function StatusPanel({ line, sub }: { line: string | null; sub: string | null }) {
  return (
    <div className="pl-panel pl-status" data-empty={line === null ? "yes" : "no"} aria-live="polite">
      <p className="pl-status-line">{line ?? ""}</p>
      <p className="pl-status-sub">{sub ?? ""}</p>
    </div>
  );
}

/** A number that counts to its new value over 600ms when it changes. With reduced motion it jumps. */
export function useCountUp(target: number, reduced: boolean, text: (value: number) => string, node: React.RefObject<HTMLElement | null>) {
  const shown = useRef(target);
  useEffect(() => {
    const element = node.current;
    if (!element) {
      shown.current = target;
      return;
    }
    if (reduced || shown.current === target) {
      shown.current = target;
      element.textContent = text(target);
      return;
    }
    const from = shown.current;
    const start = performance.now();
    let frame = 0;
    const tick = () => {
      const progress = Math.min(1, (performance.now() - start) / COUNT_MS);
      shown.current = from + (target - from) * easeOutExpo(progress);
      element.textContent = text(Math.round(shown.current));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
    // The text function never changes what a number reads as, so it is not a dependency.
  }, [target, reduced, node]);
}

/** The way out of the chain view for a doubter: the peek page for this hunt, in a new tab so the hunt keeps running here. */
function PeekLine({ huntId }: { huntId: bigint | null }) {
  if (huntId === null) return null;
  return (
    <p className="pl-chain-peek">
      {CHAIN_VIEW.peekLead}{" "}
      <a href={`/peek/${huntId}`} target="_blank" rel="noopener noreferrer">
        {CHAIN_VIEW.peekLink}
      </a>
    </p>
  );
}

export function CounterPanel({
  count,
  reduced,
  chain,
  huntId,
  captionBody = CHAIN_VIEW.captionBody,
}: {
  count: number | null;
  reduced: boolean;
  chain: boolean;
  huntId: bigint | null;
  captionBody?: string;
}) {
  const number = useRef<HTMLSpanElement>(null);
  // Before the first clue the number waits at 256, so the first clue counts down from there.
  useCountUp(count ?? SQUARES, reduced, String, number);
  return (
    <div className="pl-panel pl-counter" data-hidden={count === null ? "yes" : "no"} data-chain={chain ? "yes" : "no"}>
      <p className="pl-counter-label">Squares it could still be</p>
      {chain ? (
        <>
          <span className="face-display pl-counter-number" aria-live="off">
            ?
          </span>
          <p className="pl-counter-note">{CHAIN_VIEW.counterNote}</p>
          <div className="pl-counter-caption">
            <p className="pl-chain-caption-title">{CHAIN_VIEW.captionTitle}</p>
            <p className="pl-chain-caption-body">{captionBody}</p>
            <PeekLine huntId={huntId} />
          </div>
        </>
      ) : (
        <span ref={number} className="face-display pl-counter-number" aria-live="off">
          {count ?? SQUARES}
        </span>
      )}
    </div>
  );
}

/** What the chain holds, said once under the switch in the sheet while the chain view is on. A desktop says it in the counter panel. */
export function ChainCaption({ huntId, body = CHAIN_VIEW.captionBody }: { huntId: bigint | null; body?: string }) {
  return (
    <div className="pl-panel pl-chain-caption pl-chain-caption-sheet">
      <p className="pl-chain-caption-title">{CHAIN_VIEW.captionTitle}</p>
      <p className="pl-chain-caption-body">{body}</p>
      <PeekLine huntId={huntId} />
    </div>
  );
}

export function Ladder({ view }: { view: GameView }) {
  const dug = view.hunt?.digs.length ?? 0;
  const stake = atStake(view);
  return (
    <ul className="pl-panel pl-ladder" aria-label="Prize for finding the treasure on each dig">
      {PRIZE_LABELS.map(({ dig, prize }) => {
        const gold = stake !== null && stake.index === dig - 1;
        const state = gold ? "next" : stake?.found || dig - 1 < dug ? "used" : "later";
        return (
          <li key={dig} className="pl-ladder-row" data-state={state}>
            {`Dig ${dig} · ${prize}${gold && stake.found ? " · found" : ""}`}
          </li>
        );
      })}
    </ul>
  );
}
