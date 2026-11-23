"use client";

import { GameProviders } from "@/components/providers/GameProviders";
import type { HuntChain } from "@/lib/game/reveal";
import { useHuntActions } from "@/lib/game/useHuntActions";
import { ActionsPanel } from "./ActionsPanel";

function Actions({ chain, onChanged }: { chain: HuntChain; onChanged: () => void }) {
  const view = useHuntActions(chain, onChanged);
  return <ActionsPanel view={view} />;
}

/**
 * The reveal and publish panels with the sign-in and Zama code they need. The check page loads this file only
 * when the finished check shows an action, so a visitor with nothing to press never loads Privy at all.
 */
export function ActionsHost({ chain, onChanged }: { chain: HuntChain; onChanged: () => void }) {
  // A new check hands over a new chain. Keying the hook's component on its block drops a finished run, so the
  // player's publish panel can come in after a reveal, while Privy above it stays mounted.
  return (
    <GameProviders>
      <Actions key={chain.readAt.toString()} chain={chain} onChanged={onChanged} />
    </GameProviders>
  );
}
