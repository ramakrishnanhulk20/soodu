"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CHAIN_VIEW } from "./copy";

export type ChainChoice = "you" | "chain";

// The switch on a desktop is small, so it shows the short words. Every radio still carries the full words for readers.
const CHOICES = [
  { value: "you", label: CHAIN_VIEW.you, short: CHAIN_VIEW.youShort },
  { value: "chain", label: CHAIN_VIEW.chain, short: CHAIN_VIEW.chainShort },
] as const satisfies readonly { value: ChainChoice; label: string; short: string }[];

// The gold line is as wide as the label: it stops where each segment's side padding starts.
const LINE_INSET_PX = 14;

function arrowOf(key: string): number {
  if (key === "ArrowRight" || key === "ArrowDown") return 1;
  if (key === "ArrowLeft" || key === "ArrowUp") return -1;
  return 0;
}

export function ChainToggle({ value, onChange, where }: { value: ChainChoice; onChange: (next: ChainChoice) => void; where: "top" | "sheet" }) {
  const group = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const radios = useRef<(HTMLButtonElement | null)[]>([]);
  const [placed, setPlaced] = useState(false);

  useLayoutEffect(() => {
    const box = group.current;
    const mark = line.current;
    if (!box || !mark) return;
    const place = () => {
      const radio = radios.current[CHOICES.findIndex((choice) => choice.value === value)];
      if (!radio) return;
      mark.style.width = `${Math.max(0, radio.offsetWidth - 2 * LINE_INSET_PX)}px`;
      mark.style.transform = `translateX(${radio.offsetLeft + LINE_INSET_PX}px)`;
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(box);
    return () => watch.disconnect();
  }, [value]);

  // The line starts in place, so only a later change slides it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const onKeyDown = (event: React.KeyboardEvent, at: number) => {
    const step = arrowOf(event.key);
    if (step === 0) return;
    event.preventDefault();
    radios.current[(at + step + CHOICES.length) % CHOICES.length]?.focus();
  };

  return (
    <div ref={group} className={`pl-panel pl-toggle pl-toggle-${where}`} role="radiogroup" aria-label={CHAIN_VIEW.groupLabel} data-placed={placed ? "yes" : "no"}>
      {CHOICES.map((choice, at) => (
        <button
          key={choice.value}
          ref={(element) => {
            radios.current[at] = element;
          }}
          type="button"
          role="radio"
          aria-checked={choice.value === value}
          aria-label={choice.label}
          tabIndex={choice.value === value ? 0 : -1}
          className="pl-toggle-option"
          onClick={() => onChange(choice.value)}
          onKeyDown={(event) => onKeyDown(event, at)}
        >
          {where === "top" ? choice.short : choice.label}
        </button>
      ))}
      <span ref={line} aria-hidden className="pl-toggle-line" />
    </div>
  );
}
