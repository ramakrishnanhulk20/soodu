"use client";

import { useCallback, useEffect } from "react";
import { type Game, useGame } from "@/lib/game/useGame";
import { type Island, useIsland } from "@/lib/game/useIsland";
import { IslandScreen } from "./IslandScreen";

/**
 * The island's screen on the real engines. It must sit under GameProviders. `roundBase` is where a round's own page
 * lives, and `onView` lets a lab page keep what the screen was shown.
 */
export function LiveIsland({ sound = false, roundBase, onView }: { sound?: boolean; roundBase: string; onView?: (island: Island, seat: Game) => void }) {
  const seat = useGame();
  const island = useIsland();
  const roundHref = useCallback((roundId: bigint) => `${roundBase}/${roundId}`, [roundBase]);

  useEffect(() => {
    onView?.(island, seat);
  });

  return <IslandScreen island={island} seat={seat} sound={sound} roundHref={roundHref} />;
}
