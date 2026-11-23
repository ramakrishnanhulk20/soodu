import { Color } from "three";
import { SAND } from "@/components/island/constants";
import { lerp } from "@/lib/ease";
import { SQUARES, column, row } from "@/lib/heat";
import type { Frame } from "@/lib/timeline";
import type { StoryDirector } from "./director";

const FROST_WHITE = new Color("#EEF9F7");
const FROST_GLOW = 0.45;
const SHIMMER_PEAK = 0.3;
const SHIMMER_PULSE_MS = 300;
const SHIMMER_SWEEP_MS = 500;

// The story's changes to the island's tiles, laid over the hero's heat colours: the bands dim while the card is the
// focus, a faint shimmer sweeps across once after the treasure is buried, and the treasure tile turns frost-white.
export function makeTileAdjuster(director: StoryDirector) {
  const treasure = director.plan.hunt.treasure;
  return (_frame: Frame, out: Float32Array) => {
    const dim = director.dim.at(director.now);
    if (dim < 1) {
      for (let square = 0; square < SQUARES; square++) {
        const at = square * 4;
        if (out[at + 3] <= 0.001) continue;
        out[at] = SAND.r + (out[at] - SAND.r) * dim;
        out[at + 1] = SAND.g + (out[at + 1] - SAND.g) * dim;
        out[at + 2] = SAND.b + (out[at + 2] - SAND.b) * dim;
        out[at + 3] *= dim;
      }
    }

    const shimmer = director.now - director.shimmerAt;
    if (shimmer > 0 && shimmer < SHIMMER_SWEEP_MS + SHIMMER_PULSE_MS) {
      for (let square = 0; square < SQUARES; square++) {
        // The camera looks from the corner, so screen left to right runs along column minus row.
        const across = (column(square) - row(square) + 15) / 30;
        const local = (shimmer - across * SHIMMER_SWEEP_MS) / SHIMMER_PULSE_MS;
        if (local > 0 && local < 1) out[square * 4 + 3] += SHIMMER_PEAK * Math.sin(Math.PI * local);
      }
    }

    const frost = director.frost();
    if (frost > 0) {
      const at = treasure * 4;
      out[at] = lerp(out[at], FROST_WHITE.r, frost);
      out[at + 1] = lerp(out[at + 1], FROST_WHITE.g, frost);
      out[at + 2] = lerp(out[at + 2], FROST_WHITE.b, frost);
      out[at + 3] = lerp(out[at + 3], FROST_GLOW, frost);
    }
  };
}
