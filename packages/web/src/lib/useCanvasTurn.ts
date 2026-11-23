"use client";

import { useEffect, useState, type RefObject } from "react";

// Only one WebGL canvas may draw at a time. Each canvas reports how much of the screen it covers, and the one that
// covers the most holds the turn. A canvas that is not on screen never holds it.
const THRESHOLDS = Array.from({ length: 51 }, (_, i) => i / 50);
const areas = new Map<string, number>();
const listeners = new Map<string, (hasTurn: boolean) => void>();
let holder: string | null = null;

function elect() {
  let best: string | null = null;
  let bestArea = 0;
  for (const [id, area] of areas) {
    if (area > bestArea) {
      best = id;
      bestArea = area;
    }
  }
  // On a tie the canvas that already has the turn keeps it, so two equal canvases never flip back and forth.
  if (holder !== null && bestArea > 0 && (areas.get(holder) ?? 0) >= bestArea) best = holder;
  if (best === holder) return;
  holder = best;
  for (const [id, listener] of listeners) listener(id === holder);
}

export function useCanvasTurn(id: string, target: RefObject<HTMLElement | null>, initial: boolean): boolean {
  const [hasTurn, setHasTurn] = useState(initial);

  useEffect(() => {
    const element = target.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        areas.set(id, entry.intersectionRect.width * entry.intersectionRect.height);
        elect();
        // The first report must settle the starting guess even when nobody's turn changed.
        setHasTurn(holder === id);
      },
      { threshold: THRESHOLDS },
    );
    listeners.set(id, setHasTurn);
    observer.observe(element);
    return () => {
      observer.disconnect();
      areas.delete(id);
      listeners.delete(id);
      elect();
    };
  }, [id, target]);

  return hasTurn;
}
