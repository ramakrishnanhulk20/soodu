import { Vector3 } from "three";
import { CAMERA_DIRECTION, CAMERA_DISTANCE } from "@/components/island/constants";
import { cameraFor, rimBounds } from "@/components/island/framing";

const FOV = 32;
const FIT_WIDTH = 0.9;
const FIT_HEIGHT = 0.8;
// On a phone the hero's island block is 62% of the screen tall and the story's is 46%, so the camera comes closer
// in the same proportion.
const MOBILE_BLOCK_RATIO = 46 / 62;

export type StoryLayout = "desktop" | "mobile";

// How far back the camera sits. Wide screens use the hero's desktop distance, phones use the hero's phone distance
// scaled to the block. Either way the camera moves back if the island's rim would not fit the block with room to spare.
export function storyDistance(layout: StoryLayout, width: number, height: number): number {
  const direction = new Vector3(...CAMERA_DIRECTION[layout]).normalize();
  let reach = layout === "mobile" ? CAMERA_DISTANCE.mobile * MOBILE_BLOCK_RATIO : CAMERA_DISTANCE.desktop;
  for (let i = 0; i < 8; i++) {
    const rim = rimBounds(cameraFor(width, height, FOV, direction, reach), width, height);
    const ratio = Math.max((rim.right - rim.left) / (width * FIT_WIDTH), (rim.bottom - rim.top) / (height * FIT_HEIGHT));
    if (ratio <= 1) break;
    reach *= ratio * 1.002;
  }
  return reach;
}
