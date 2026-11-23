import { Color } from "three";
import { column, row } from "@/lib/heat";

export const DUSK = "#160F24";
export const FLOOR_Y = -14;
export const TILE_SPACING = 0.9;
export const TILE_REST_Y = 0.18;
export const TILE_TOP_Y = 0.29;

// Heat colour and emissive strength for each clue level, straight from the design spec.
export const HEAT = [
  { hex: "#C9C2D9", emissive: 0.06 },
  { hex: "#A9B2E6", emissive: 0.16 },
  { hex: "#FF9A5C", emissive: 0.6 },
  { hex: "#FF7A45", emissive: 1.0 },
  { hex: "#FF6B3D", emissive: 1.6 },
  { hex: "#FFD27A", emissive: 2.4 },
] as const;

export const SAND = new Color("#E8C48A");
export const SAND_DARK = new Color("#9C7E58");

export function tileX(square: number): number {
  return (column(square) - 7.5) * TILE_SPACING;
}

export function tileZ(square: number): number {
  return (row(square) - 7.5) * TILE_SPACING;
}

// A small seeded random generator so the scattered rocks and grass look the same on every load.
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// desktop is 1280px and wider, laptop is 1024 to 1279px, mobile is everything below 1024px.
export type Layout = "desktop" | "laptop" | "mobile";

// The camera looks at [0, 0.5, 0] from this direction. How far back it sits depends on the screen. On desktop and
// laptop these are the closest it may come; Rig moves it further back when the copy, the nav or the replay bar
// would otherwise touch the island. The mobile distance is the measured one that fits the whole island.
export const CAMERA_DIRECTION: Record<Layout, [number, number, number]> = {
  desktop: [28, 25.75, 28],
  laptop: [28, 25.75, 28],
  mobile: [34, 31.5, 34],
};

export const CAMERA_DISTANCE: Record<Layout, number> = {
  desktop: 56,
  laptop: 72,
  mobile: Math.hypot(34, 31.5, 34),
};

export function cameraStart(layout: Layout, distance: number = CAMERA_DISTANCE[layout]): [number, number, number] {
  const [x, y, z] = CAMERA_DIRECTION[layout];
  const length = Math.hypot(x, y, z);
  return [(x / length) * distance, 0.5 + (y / length) * distance, (z / length) * distance];
}

// Fog starts just behind the island and ends far out, in proportion to the camera distance.
export const FOG_NEAR_RATIO = 1.04;
export const FOG_FAR_RATIO = 2.58;

export interface SceneQuality {
  puffCount: number;
  sparkleCount: number;
  coinCount: number;
  shadowMapSize: number;
  maxDpr: number;
}

export const QUALITY: Record<Layout, SceneQuality> = {
  desktop: { puffCount: 14, sparkleCount: 40, coinCount: 10, shadowMapSize: 2048, maxDpr: 1.75 },
  laptop: { puffCount: 14, sparkleCount: 40, coinCount: 10, shadowMapSize: 2048, maxDpr: 1.75 },
  mobile: { puffCount: 8, sparkleCount: 24, coinCount: 6, shadowMapSize: 1024, maxDpr: 1.5 },
};

// Props sit on the rim, outside the dig grid. Rocks and grass keep clear of every one of these.
export const PROPS = [
  { x: -8.6, z: -4.5, clear: 1.9 },
  { x: 9.6, z: 2.9, clear: 1.9 },
  { x: 6.9, z: 7.4, clear: 2.4 },
  { x: 7.6, z: -7.2, clear: 1.3 },
] as const;
