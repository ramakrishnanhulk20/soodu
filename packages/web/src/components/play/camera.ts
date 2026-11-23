import { Vector3, type PerspectiveCamera } from "three";
import type { CameraOverride } from "@/components/island/cameraOverride";
import { TILE_SPACING, TILE_TOP_Y } from "@/components/island/constants";
import { cameraFor, project } from "@/components/island/framing";
import { clamp01, easeInOutCubic } from "@/lib/ease";

/** The play camera sits straight in front of the board, higher than the hero's, so columns run left to right. */
export const PLAY_POLAR_WIDE = 0.62;
/**
 * On a phone the camera looks down more steeply so the far row of tiles is as big as the board width allows. The
 * angle was found by stepping down from 0.62 in 0.04 and measuring the far row at 375x812:
 * no angle reaches 18px, and the floor, 0.26, gives the best far row, 17.9px.
 */
export const PLAY_POLAR_NARROW = 0.26;
export const PLAY_AZIMUTH = 0;
const FOV = 32;
const GLIDE_HOME_MS = 600;

const GRID_EDGE = 7.5 * TILE_SPACING + 0.41;
function directionFor(polar: number): Vector3 {
  return new Vector3(Math.sin(polar) * Math.sin(PLAY_AZIMUTH), Math.cos(polar), Math.sin(polar) * Math.cos(PLAY_AZIMUTH));
}

/** The share of the screen width the board takes: 62% on a wide screen, 92% on a phone. */
export const WIDTH_SHARE = { wide: 0.62, narrow: 0.92 } as const;
// Even when the width allows more, the board never grows taller than this share of the free height.
const HEIGHT_SHARE = 1;

export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function gridBounds(width: number, height: number, distance: number, polar: number): Bounds {
  const camera = cameraFor(width, height, FOV, directionFor(polar), distance);
  const bounds = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const [x, z] of [
    [-GRID_EDGE, -GRID_EDGE],
    [GRID_EDGE, -GRID_EDGE],
    [GRID_EDGE, GRID_EDGE],
    [-GRID_EDGE, GRID_EDGE],
  ]) {
    const [px, py] = project(camera, width, height, x, TILE_TOP_Y, z);
    bounds.left = Math.min(bounds.left, px);
    bounds.right = Math.max(bounds.right, px);
    bounds.top = Math.min(bounds.top, py);
    bounds.bottom = Math.max(bounds.bottom, py);
  }
  return bounds;
}

// The board gets smaller as the camera moves back, so a bisection finds the distance for a wanted size.
function distanceFor(width: number, height: number, polar: number, measure: (bounds: Bounds) => number, wanted: number): number {
  let near = 6;
  let far = 400;
  for (let i = 0; i < 50; i++) {
    const mid = (near + far) / 2;
    if (measure(gridBounds(width, height, mid, polar)) > wanted) near = mid;
    else far = mid;
  }
  return (near + far) / 2;
}

export interface PlayFraming {
  distance: number;
  /** How far to move the picture up, in pixels, so the board sits in the free space. */
  offsetY: number;
  bounds: Bounds;
}

/**
 * Where the camera sits so the board fills the wanted share of the width, shrunk if it would be taller than the
 * free height, and how far the picture moves so the board is centred between the top and bottom insets.
 */
export function playFraming(width: number, height: number, share: number, polar: number, top: number, bottom: number): PlayFraming {
  const free = Math.max(120, height - top - bottom);
  let distance = distanceFor(width, height, polar, (b) => b.right - b.left, width * share);
  let bounds = gridBounds(width, height, distance, polar);
  if (bounds.bottom - bounds.top > free * HEIGHT_SHARE) {
    distance = distanceFor(width, height, polar, (b) => b.bottom - b.top, free * HEIGHT_SHARE);
    bounds = gridBounds(width, height, distance, polar);
  }
  const centre = (bounds.top + bounds.bottom) / 2;
  const wanted = top + free / 2;
  return { distance, offsetY: centre - wanted, bounds };
}

function turnBetween(from: number, to: number): number {
  const gap = to - from;
  return Math.atan2(Math.sin(gap), Math.cos(gap));
}

/** The reset view button's glide: turns the camera back to the front of the board over 600ms. */
export class PlayCamera implements CameraOverride {
  private pending = false;
  private glide: { from: number; start: number } | null = null;
  private now = 0;

  constructor(
    private readonly reduced: boolean,
    private readonly polar: number,
  ) {}

  reset(): void {
    this.pending = true;
  }

  engaged(): boolean {
    return this.glide !== null;
  }

  dragStarted(): void {
    this.glide = null;
    this.pending = false;
  }

  update({ camera, controls, deltaMs }: Parameters<CameraOverride["update"]>[0]): void {
    this.now += Math.min(deltaMs, 100);
    if (this.pending) {
      this.pending = false;
      const from = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
      this.glide = { from, start: this.now };
    }
    const glide = this.glide;
    if (glide === null) return;
    const progress = this.reduced ? 1 : clamp01((this.now - glide.start) / GLIDE_HOME_MS);
    const azimuth = glide.from + turnBetween(glide.from, PLAY_AZIMUTH) * easeInOutCubic(progress);
    place(camera, controls.target, azimuth, this.polar);
    if (progress >= 1) this.glide = null;
  }
}

function place(camera: PerspectiveCamera, target: Vector3, azimuth: number, polar: number): void {
  const radius = camera.position.distanceTo(target);
  camera.position.set(
    target.x + radius * Math.sin(polar) * Math.sin(azimuth),
    target.y + radius * Math.cos(polar),
    target.z + radius * Math.sin(polar) * Math.cos(azimuth),
  );
}
