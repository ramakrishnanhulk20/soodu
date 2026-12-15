"use client";

import { type RefObject, useEffect, useState } from "react";

interface HuntPickerProps {
  /** The id in the page's address, so the field follows the back button. */
  current: string | null;
  /** The visitor's text through parseHuntId: a hunt number, or null. */
  parse: (input: string) => bigint | null;
  /** A valid hunt number. */
  onAsk: (huntId: bigint) => void;
  /** Anything else. */
  onRefuse: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** The button's word; the peek page says "Peek". */
  label?: string;
  /** What the number names; a round's check says "Round". */
  noun?: string;
}

export function HuntPicker({ current, parse, onAsk, onRefuse, inputRef, label = "Check", noun = "Hunt" }: HuntPickerProps) {
  const [text, setText] = useState(current ?? "");

  useEffect(() => {
    setText(current ?? "");
  }, [current]);

  return (
    <form
      className="ck-picker"
      onSubmit={(event) => {
        event.preventDefault();
        const huntId = parse(text.trim());
        if (huntId === null) onRefuse();
        else onAsk(huntId);
      }}
    >
      <input
        ref={inputRef}
        className="ck-input face-mono"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        placeholder={`${noun} #`}
        aria-label={`${noun} number`}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="btn btn-small">
        {label}
      </button>
    </form>
  );
}
