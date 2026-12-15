"use client";

import { LiveIsland } from "@/components/islandplay/LiveIsland";
import { plainIsland } from "@/components/islandplay/views";
import type { Game } from "@/lib/game/useGame";
import type { Island } from "@/lib/game/useIsland";

declare global {
  interface Window {
    __sooduIslandPlay?: unknown[];
  }
}

const PAGE_LOADED_AT = Date.now();

/*
 * The recording lives outside React: the Zama provider mounts above the screen at sign-in, which remounts it, and
 * the recording must keep its first views, the signed-out one included.
 */
const recording: { views: unknown[]; lastKey: string | null } = { views: [], lastKey: null };

/** Keeps every view the screen is shown that differs from the one before, so a real round can be saved and replayed. */
function record(island: Island, seat: Game): void {
  const view = plainIsland(island);
  const key = JSON.stringify([seat.phase, seat.isGuest, view]);
  window.__sooduIslandPlay = recording.views;
  if (key === recording.lastKey) return;
  recording.lastKey = key;
  recording.views.push({ t: Date.now() - PAGE_LOADED_AT, solo: seat.phase, isGuest: seat.isGuest, view });
}

export function IslandLab({ sound, roundBase }: { sound: boolean; roundBase: string }) {
  return <LiveIsland sound={sound} roundBase={roundBase} onView={record} />;
}
