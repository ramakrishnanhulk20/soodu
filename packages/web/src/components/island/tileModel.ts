import { clamp01, easeInOutCubic, lerp } from "@/lib/ease";
import { SQUARES } from "@/lib/heat";
import { BAND_FADE_MS, RIPPLE_MS_PER_UNIT, stepOf, type HuntPlan } from "@/lib/timeline";
import { HEAT, SAND, SAND_DARK } from "./constants";
import { Color } from "three";

export const HEAT_COLORS = HEAT.map((level) => new Color(level.hex));
const RULED_OUT_MS = 400;
const BACK_TO_SAND_MS = 700;
const DIM_TO = 0.5;

export interface TileModel {
  plan: HuntPlan;
  bandCount: number;
  // For tile * bandCount + band: the distance from the dug square when the band covers the tile, else -1.
  memberDistance: Int8Array;
}

export function buildTileModel(plan: HuntPlan): TileModel {
  const bandCount = plan.bands.length;
  const memberDistance = new Int8Array(SQUARES * Math.max(bandCount, 1)).fill(-1);
  plan.bands.forEach((band, j) => {
    for (const { cell, d } of band.cells) memberDistance[cell * bandCount + j] = d;
  });
  return { plan, bandCount, memberDistance };
}

// Writes red, green, blue and emissive strength for every tile into out (4 numbers per tile). The result
// depends only on the time, so a frame can be drawn at any moment of the replay.
export function evaluateTiles(model: TileModel, t: number, out: Float32Array) {
  const { plan, bandCount, memberDistance } = model;
  const backToSand = easeInOutCubic((t - plan.exitStart) / BACK_TO_SAND_MS);
  const noHit = plan.hitIndex === null;

  for (let cell = 0; cell < SQUARES; cell++) {
    let r: number = SAND.r;
    let g: number = SAND.g;
    let b: number = SAND.b;
    let full = 0;
    let dim = 1;
    let seen = false;

    const ruledOutAt = plan.elimStep[cell];
    if (ruledOutAt >= 0) {
      const p = easeInOutCubic((t - stepOf(plan, ruledOutAt)) / RULED_OUT_MS);
      r = lerp(r, SAND_DARK.r, p);
      g = lerp(g, SAND_DARK.g, p);
      b = lerp(b, SAND_DARK.b, p);
    }

    for (let j = 0; j < bandCount; j++) {
      const band = plan.bands[j];
      const d = memberDistance[cell * bandCount + j];
      if (d >= 0) {
        const p = easeInOutCubic((t - band.stepStart - d * RIPPLE_MS_PER_UNIT) / BAND_FADE_MS);
        if (p <= 0) continue;
        const heat = HEAT_COLORS[band.clue];
        r = lerp(r, heat.r, p);
        g = lerp(g, heat.g, p);
        b = lerp(b, heat.b, p);
        full = lerp(full, HEAT[band.clue].emissive, p);
        dim = lerp(dim, 1, p);
        seen = true;
      } else if (seen) {
        // Older bands keep their colour but fall to half strength once a newer band starts.
        dim = Math.min(dim, lerp(1, DIM_TO, easeInOutCubic((t - band.stepStart) / BAND_FADE_MS)));
      }
    }

    if (noHit && cell === plan.hunt.treasure) {
      const p = easeInOutCubic((t - plan.endTime) / BAND_FADE_MS);
      if (p > 0) {
        const heat = HEAT_COLORS[5];
        r = lerp(r, heat.r, p);
        g = lerp(g, heat.g, p);
        b = lerp(b, heat.b, p);
        full = lerp(full, HEAT[5].emissive, p);
        dim = lerp(dim, 1, p);
      }
    }

    if (backToSand > 0) {
      r = lerp(r, SAND.r, backToSand);
      g = lerp(g, SAND.g, backToSand);
      b = lerp(b, SAND.b, backToSand);
    }

    const at = cell * 4;
    out[at] = r;
    out[at + 1] = g;
    out[at + 2] = b;
    out[at + 3] = full * dim * (1 - clamp01(backToSand));
  }
}
