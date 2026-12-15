"use client";

import { useMemo } from "react";
import { type ActionsView, ActionsPanel } from "@/components/check/ActionsPanel";
import { GameProviders } from "@/components/providers/GameProviders";
import type { RoundCheck } from "@/lib/game/islandCheck";
import { type RoundBook, useRoundActions } from "@/lib/game/useRoundActions";
import { publishCopyOf } from "./model";

function Actions({ check, onChanged }: { check: RoundCheck; onChanged: () => void }) {
  const books = useMemo<RoundBook[]>(() => check.books.map((book) => ({ bookId: book.bookId, player: book.player, published: book.published })), [check.books]);
  const round = useRoundActions(check.chain, books, onChanged);

  // One book at a time: the one being published, or the first the signed-in player may publish. The next book's
  // panel comes in after the check that follows.
  const bookId = round.publishing ?? round.canPublish[0] ?? null;
  const view = useMemo<ActionsView>(
    () => ({
      phase: round.phase,
      step: round.step,
      signedIn: round.signedIn,
      isPlayer: round.signedIn ? round.canPublish.length > 0 : null,
      canReveal: round.canReveal,
      canPublish: round.canPublish.length > 0,
      error: round.error,
      reveal: round.reveal,
      publish: () => {
        if (bookId !== null) round.publish(bookId);
      },
      retry: round.retry,
    }),
    [round, bookId],
  );
  return <ActionsPanel view={view} publishCopy={bookId === null ? null : publishCopyOf(bookId)} />;
}

/**
 * The reveal and publish panels of a round with the sign-in and Zama code they need. The round's page loads this
 * file only when a finished check shows an action, so a visitor with nothing to press never loads Privy at all.
 */
export function RoundActionsHost({ check, onChanged }: { check: RoundCheck; onChanged: () => void }) {
  // A reveal or a publish that landed changes the stage or the published books. Keying the hook's component on
  // both drops the finished run, so the next panel can come in, while Privy above it stays mounted. The block is
  // left out of the key on purpose: a waiting round is read again every half minute.
  const chain = check.chain;
  const published = check.books.filter((book) => book.published).map((book) => book.bookId).join(",");
  return (
    <GameProviders>
      <Actions key={`${chain.roundId}:${chain.stage}:${published}`} check={check} onChanged={onChanged} />
    </GameProviders>
  );
}
