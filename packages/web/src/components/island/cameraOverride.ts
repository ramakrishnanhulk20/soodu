import type { PerspectiveCamera, Scene, Vector3 } from "three";

// A way for a section other than the hero to take the camera over for a while. The rig asks it once per frame,
// after the idle sway and before the orbit controls. The hero never passes one.
export interface CameraOverride {
  // True while the override has moved the camera away from the layout's own view. The idle sway stays off.
  engaged(): boolean;
  update(view: {
    camera: PerspectiveCamera;
    controls: { target: Vector3 };
    scene: Scene;
    // The camera's distance from the island's middle in the layout's own view.
    distance: number;
    deltaMs: number;
  }): void;
  dragStarted(): void;
}
