"use client";

import { useEffect } from "react";
import { latestDirector } from "@/components/play/director";

declare global {
  interface Window {
    __sooduColours?: () => { colours: number[]; dipped: number[]; hovered: number; selected: number } | null;
  }
}

/** Lab review pages only: lets a script read the colour and glow the board is drawing, square by square. */
export function ColourProbe() {
  useEffect(() => {
    window.__sooduColours = () => {
      const director = latestDirector();
      if (director === null || director.colours === null) return null;
      return {
        colours: Array.from(director.colours),
        dipped: Array.from(director.look.dipped),
        hovered: director.look.hovered,
        selected: director.look.selected,
      };
    };
    return () => {
      delete window.__sooduColours;
    };
  }, []);
  return null;
}
