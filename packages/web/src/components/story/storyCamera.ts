import { Raycaster, Vector3, type Object3D, type PerspectiveCamera, type Scene } from "three";
import type { CameraOverride } from "@/components/island/cameraOverride";
import { tileX, tileZ } from "@/components/island/constants";
import { LOOK_AT } from "@/components/island/framing";
import { easeInOutCubic, lerp } from "@/lib/ease";

// The story camera. The island's own view is the camera the story starts with. In step 5, the chest rises and the
// hit plays, so the camera swings to the nearest angle where the chest is in clear view, moves in, and looks at the
// chest's tile. Leaving step 5 either way, it glides back to the island's own view.
const FOCUS_MS = 1100;
const RETURN_MS = 900;
const SEARCH_STEP = 0.05;
const SEARCH_RANGE = 0.9;
// The story's camera starts at this angle round the island (the camera sits on the diagonal, see CAMERA_DIRECTION).
const HOME_AZIMUTH = Math.PI / 4;
const FOCUS_HEIGHT = 0.6;
const CLEAR_GAP = 0.05;

// The open chest, from Chest.tsx: it rises to 0.35 above the sand, the body is 1 by 0.6 by 0.7, the lid hinges at the
// back and swings open by 1.9 radians, and the whole chest is turned a quarter of a half turn about its own middle.
const CHEST_BASE_Y = 0.35;
const CHEST_TURN = Math.PI / 4;
const BODY = { width: 1, height: 0.6, depth: 0.7 };
const LID = { width: 1, height: 0.25, depth: 0.7, hingeY: 0.6, hingeZ: -0.35, open: -1.9 };

// Points on the open chest that must all be visible: the middle of the body and the top of the lid, which the order
// asks for, then the corners of the body and of the lid, pushed out by a margin so the chest has air round it and
// does not just graze a palm's leaves.
const MARGIN = 0.3;
function chestPoints(tileCentreX: number, tileCentreZ: number): { key: Vector3[]; all: Vector3[] } {
  const place = (x: number, y: number, z: number) =>
    new Vector3(
      tileCentreX + x * Math.cos(CHEST_TURN) + z * Math.sin(CHEST_TURN),
      CHEST_BASE_Y + y,
      tileCentreZ - x * Math.sin(CHEST_TURN) + z * Math.cos(CHEST_TURN),
    );
  const middle = place(0, BODY.height / 2, 0);
  const lidTip = (() => {
    const cos = Math.cos(LID.open);
    const sin = Math.sin(LID.open);
    const y = LID.height * cos - LID.depth * sin;
    const z = LID.height * sin + LID.depth * cos;
    return place(0, LID.hingeY + y, LID.hingeZ + z);
  })();
  const corners: Vector3[] = [];
  for (const x of [-BODY.width / 2 - MARGIN, BODY.width / 2 + MARGIN]) {
    for (const y of [0, BODY.height]) {
      for (const z of [-BODY.depth / 2 - MARGIN, BODY.depth / 2 + MARGIN]) corners.push(place(x, y, z));
    }
  }
  const cos = Math.cos(LID.open);
  const sin = Math.sin(LID.open);
  for (const x of [-LID.width / 2 - MARGIN, LID.width / 2 + MARGIN]) {
    for (const y of [0, LID.height]) {
      for (const z of [0, LID.depth]) {
        corners.push(place(x, LID.hingeY + y * cos - z * sin, LID.hingeZ + y * sin + z * cos));
      }
    }
  }
  return { key: [middle, lidTip], all: [middle, lidTip, ...corners] };
}

interface Pose {
  target: Vector3;
  azimuth: number;
  radius: number;
}

interface Glide {
  from: Pose;
  to: Pose;
  start: number;
  duration: number;
  returning: boolean;
}

function turnBetween(from: number, to: number): number {
  const gap = to - from;
  return Math.atan2(Math.sin(gap), Math.cos(gap));
}

export class StoryCamera implements CameraOverride {
  private step = 0;
  private request: "focus" | "story" | null = null;
  private focused = false;
  private holding = false;
  private glide: Glide | null = null;
  private focusPose: Pose | null = null;
  private now = 0;
  private readonly raycaster = new Raycaster();
  private readonly offset = new Vector3();
  private readonly origin = new Vector3();
  private readonly direction = new Vector3();
  private readonly points: { key: Vector3[]; all: Vector3[] };

  constructor(
    private readonly treasure: number,
    // How much closer the camera comes in step 5: 0.7 on wide screens, 0.8 on phones.
    private readonly focusScale: number,
    private readonly reduced: boolean,
  ) {
    this.points = chestPoints(tileX(treasure), tileZ(treasure));
  }

  setStep(next: number) {
    if (next === 5 && this.step !== 5) this.request = "focus";
    else if (this.step === 5 && next !== 5) this.request = "story";
    this.step = next;
  }

  engaged(): boolean {
    return this.focused;
  }

  // A drag takes the camera back from the story. The camera stays where the visitor left it until the step changes.
  // A drag while the camera is already gliding home is ignored, so the way back always finishes.
  dragStarted() {
    if (!this.focused || this.glide?.returning) return;
    this.holding = false;
    this.glide = null;
  }

  update({
    camera,
    controls,
    scene,
    distance,
    deltaMs,
  }: Parameters<CameraOverride["update"]>[0]) {
    this.now += Math.min(deltaMs, 100);
    const request = this.request;
    this.request = null;
    if (request === "focus") this.beginFocus(camera, controls.target, scene, distance);
    else if (request === "story" && this.focused) this.beginReturn(camera, controls.target, distance);

    if (this.glide) {
      const glide = this.glide;
      const progress = glide.duration <= 0 ? 1 : Math.min(1, (this.now - glide.start) / glide.duration);
      const eased = easeInOutCubic(progress);
      this.place(camera, controls.target, {
        target: new Vector3().lerpVectors(glide.from.target, glide.to.target, eased),
        azimuth: glide.from.azimuth + turnBetween(glide.from.azimuth, glide.to.azimuth) * eased,
        radius: lerp(glide.from.radius, glide.to.radius, eased),
      });
      if (progress >= 1) {
        this.glide = null;
        if (glide.returning) this.focused = false;
      }
    } else if (this.holding && this.focusPose) {
      this.place(camera, controls.target, this.focusPose);
    }
  }

  private live(camera: PerspectiveCamera, target: Vector3): Pose {
    this.offset.copy(camera.position).sub(target);
    return { target: target.clone(), azimuth: Math.atan2(this.offset.x, this.offset.z), radius: this.offset.length() };
  }

  // Puts the camera at the pose, keeping the up and down angle it already has.
  private place(camera: PerspectiveCamera, target: Vector3, pose: Pose) {
    this.offset.copy(camera.position).sub(target);
    const polar = Math.acos(Math.min(1, Math.max(-1, this.offset.y / this.offset.length())));
    target.copy(pose.target);
    camera.position.set(
      pose.target.x + pose.radius * Math.sin(polar) * Math.sin(pose.azimuth),
      pose.target.y + pose.radius * Math.cos(polar),
      pose.target.z + pose.radius * Math.sin(polar) * Math.cos(pose.azimuth),
    );
  }

  private beginFocus(camera: PerspectiveCamera, target: Vector3, scene: Scene, distance: number) {
    const from = this.live(camera, target);
    const spot = new Vector3(tileX(this.treasure), FOCUS_HEIGHT, tileZ(this.treasure));
    const radius = distance * this.focusScale;
    const polar = Math.acos(Math.min(1, Math.max(-1, this.offset.y / from.radius)));
    this.focusPose = { target: spot, azimuth: this.clearAzimuth(scene, camera, spot, polar, radius), radius };
    this.focused = true;
    this.holding = true;
    this.glide = { from, to: this.focusPose, start: this.now, duration: this.reduced ? 0 : FOCUS_MS, returning: false };
  }

  private beginReturn(camera: PerspectiveCamera, target: Vector3, distance: number) {
    this.holding = false;
    const from = this.live(camera, target);
    this.glide = {
      from,
      to: { target: LOOK_AT.clone(), azimuth: HOME_AZIMUTH, radius: distance },
      start: this.now,
      duration: this.reduced ? 0 : RETURN_MS,
      returning: true,
    };
  }

  // The angle nearest the home angle, within 0.9 either way, from which rays from the camera to the open chest are not
  // stopped by a palm, the signpost or the lantern. The first pass wants every corner of the chest in view. If no
  // angle manages that, the second pass wants the middle of the body and the top of the lid. If none does, home.
  private clearAzimuth(scene: Scene, camera: PerspectiveCamera, target: Vector3, polar: number, radius: number): number {
    const blockers: Object3D[] = [];
    scene.traverse((object) => {
      if (object.userData.occluder === true) blockers.push(object);
    });
    scene.updateMatrixWorld(true);
    this.raycaster.camera = camera;

    const steps = Math.round(SEARCH_RANGE / SEARCH_STEP);
    const offsets = [0];
    for (let k = 1; k <= steps; k++) offsets.push(k * SEARCH_STEP, -k * SEARCH_STEP);
    for (const points of [this.points.all, this.points.key]) {
      for (const turn of offsets) {
        const azimuth = HOME_AZIMUTH + turn;
        this.origin.set(
          target.x + radius * Math.sin(polar) * Math.sin(azimuth),
          target.y + radius * Math.cos(polar),
          target.z + radius * Math.sin(polar) * Math.cos(azimuth),
        );
        if (this.canSeeAll(blockers, points)) return azimuth;
      }
    }
    return HOME_AZIMUTH;
  }

  private canSeeAll(blockers: Object3D[], points: Vector3[]): boolean {
    for (const point of points) {
      this.direction.copy(point).sub(this.origin);
      const length = this.direction.length();
      this.direction.divideScalar(length);
      this.raycaster.set(this.origin, this.direction);
      this.raycaster.far = length - CLEAR_GAP;
      if (this.raycaster.intersectObjects(blockers, true).length > 0) return false;
    }
    return true;
  }
}
