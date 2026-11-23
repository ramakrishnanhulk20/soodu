import { TILE_TOP_Y, tileX, tileZ } from "@/components/island/constants";
import { easeOutCubic } from "@/components/island/motion";
import { clamp01, lerp } from "@/lib/ease";
import { COIN_COUNT, PAID_COINS } from "@/lib/story";

// The signpost stands at the corner of the island. The coin stack sits beside the board, on bare sand.
export const SIGN = { x: 6.9, z: 7.4 };
export const STACK = { x: 9.1, z: 5.0 };
const SAND_TOP = 0.15;

// The coins are the hero chest's coin model, a little larger so a stack of twelve reads from the camera.
export const COIN_SCALE = 2.8;
const COIN_THICKNESS = 0.04 * COIN_SCALE;
// A thin gap between coins, so the column reads as a stack of coins and not one gold post.
const COIN_PITCH = COIN_THICKNESS * 1.3;
const DROP_FROM_Y = 6.5;
const FLIGHT_ARC = 3.4;
const GRID_CENTRE_Y = 0.55;

export const STACK_TOP_Y = SAND_TOP + COIN_COUNT * COIN_PITCH;

export interface Pose {
  x: number;
  y: number;
  z: number;
  scale: number;
}

// Each coin sits a hair off the middle, as if stacked by hand. It is the same for every load.
function wobble(index: number, axis: number): number {
  return (((index * 37 + axis * 11) % 7) - 3) * 0.012;
}

function stackY(index: number): number {
  return SAND_TOP + COIN_THICKNESS / 2 + index * COIN_PITCH;
}

// Where coin number index is for a phase from -1 (above, out of sight) through 0 (in the stack) to 1 (flown).
export function coinPose(index: number, phase: number, out: Pose) {
  const rest = stackY(index);
  if (phase <= -1) {
    out.scale = 0;
    return;
  }
  if (phase < 0) {
    const u = phase + 1;
    // The coin slides over from above the signpost while it is still high, then falls straight down.
    const slide = easeOutCubic(clamp01(u / 0.6));
    out.x = lerp(SIGN.x, STACK.x, slide) + wobble(index, 0);
    out.z = lerp(SIGN.z, STACK.z, slide) + wobble(index, 1);
    out.y = lerp(DROP_FROM_Y, rest, u);
    out.scale = 1;
    return;
  }
  if (phase >= 1) {
    out.scale = 0;
    return;
  }
  const ring = ((index - (COIN_COUNT - PAID_COINS)) / PAID_COINS) * Math.PI * 2;
  const endX = Math.cos(ring) * 0.6;
  const endZ = Math.sin(ring) * 0.6;
  out.x = lerp(STACK.x + wobble(index, 0), endX, phase);
  out.z = lerp(STACK.z + wobble(index, 1), endZ, phase);
  out.y = lerp(rest, GRID_CENTRE_Y, phase) + FLIGHT_ARC * 4 * phase * (1 - phase);
  out.scale = phase > 0.85 ? (1 - phase) / 0.15 : 1;
}

export const CUBE_SIZE = 0.5;
const CUBE_TOP_Y = 5.2;
const CUBE_SUNK_Y = -0.3;

export function cubeY(phase: number): number {
  return lerp(CUBE_TOP_Y, CUBE_SUNK_Y, phase);
}

export function cubeScale(phase: number): number {
  return clamp01(phase / 0.1);
}

export function tilePoint(square: number, height: number): [number, number, number] {
  return [tileX(square), TILE_TOP_Y + height, tileZ(square)];
}
