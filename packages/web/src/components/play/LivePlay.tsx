"use client";

import { useGame } from "@/lib/game/useGame";
import { PlayScreen } from "./PlayScreen";

/** The play screen on the real engine. It must sit under GameProviders. */
export function LivePlay({ sound = false, startTime = false }: { sound?: boolean; startTime?: boolean }) {
  const game = useGame();
  return <PlayScreen view={game} actions={game} sound={sound} startTime={startTime} />;
}
