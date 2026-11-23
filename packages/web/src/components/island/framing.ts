import { PerspectiveCamera, Vector3 } from "three";

// This file imports only three, so a framing check outside the browser can run the same code the page runs.

export const LOOK_AT = new Vector3(0, 0.5, 0);
export const NAV_HEIGHT = 72;
// The island's centre sits this far across the canvas on wide screens.
export const CENTRE_X = 0.7;
// Gap kept between the rim and the nav, and between the rim and the replay bar.
export const EDGE_GAP = 24;
// Gap kept between the rim and the right edge of the copy.
export const COPY_GAP = 40;
export const RIGHT_MARGIN = 0.05;

const RIM_RADIUS = 11.05;
const RIM_Y = 0.15;
const RIM_POINTS = 360;

// Where the copy and the replay bar sit on the page, in pixels from the top left of the hero.
export interface WideFrame {
  barTop: number;
  copyRight: number;
}

export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Framing {
  distance: number;
  offsetX: number;
  offsetY: number;
  rim: Bounds;
}

export function cameraFor(width: number, height: number, fov: number, direction: Vector3, distance: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(fov, width / height, 0.1, 500);
  camera.position.copy(LOOK_AT).addScaledVector(direction, distance);
  camera.lookAt(LOOK_AT);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

export function project(camera: PerspectiveCamera, width: number, height: number, x: number, y: number, z: number): [number, number] {
  const point = new Vector3(x, y, z).project(camera);
  return [(point.x * 0.5 + 0.5) * width, (-point.y * 0.5 + 0.5) * height];
}

// The outline of the island's rim on screen, before any view offset is applied.
export function rimBounds(camera: PerspectiveCamera, width: number, height: number): Bounds {
  const bounds = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (let i = 0; i < RIM_POINTS; i++) {
    const angle = (i / RIM_POINTS) * Math.PI * 2;
    const [x, y] = project(camera, width, height, Math.cos(angle) * RIM_RADIUS, RIM_Y, Math.sin(angle) * RIM_RADIUS);
    bounds.left = Math.min(bounds.left, x);
    bounds.right = Math.max(bounds.right, x);
    bounds.top = Math.min(bounds.top, y);
    bounds.bottom = Math.max(bounds.bottom, y);
  }
  return bounds;
}

// Wide screens: the camera never sits closer than the given distance, moves back if the rim would come within
// its gaps of the copy, the right edge, the nav or the bar, and the view is shifted so the rim's centre lands at
// 70% across and halfway between the nav and the bar.
export function frameIsland(
  width: number,
  height: number,
  fov: number,
  direction: Vector3,
  distance: number,
  frame: WideFrame,
): Framing {
  const targetX = CENTRE_X * width;
  const targetY = (NAV_HEIGHT + frame.barTop) / 2;
  const roomX = Math.min((1 - RIGHT_MARGIN) * width - targetX, targetX - (frame.copyRight + COPY_GAP));
  const roomY = (frame.barTop - EDGE_GAP - (NAV_HEIGHT + EDGE_GAP)) / 2;

  let reach = distance;
  for (let i = 0; i < 8 && roomX > 0 && roomY > 0; i++) {
    const rim = rimBounds(cameraFor(width, height, fov, direction, reach), width, height);
    const ratio = Math.max((rim.right - rim.left) / 2 / roomX, (rim.bottom - rim.top) / 2 / roomY);
    if (ratio <= 1) break;
    reach *= ratio * 1.002;
  }

  const rim = rimBounds(cameraFor(width, height, fov, direction, reach), width, height);
  const shiftX = targetX - (rim.left + rim.right) / 2;
  const shiftY = targetY - (rim.top + rim.bottom) / 2;
  return {
    distance: reach,
    // A view offset moves the window, so the picture moves the other way.
    offsetX: -shiftX,
    offsetY: -shiftY,
    rim: { left: rim.left + shiftX, right: rim.right + shiftX, top: rim.top + shiftY, bottom: rim.bottom + shiftY },
  };
}
