"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { type MutableRefObject, type RefObject, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Color, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, Plane, Raycaster, Vector2, Vector3 } from "three";
import { seeded, TILE_REST_Y, TILE_SPACING, TILE_TOP_Y, tileX, tileZ } from "@/components/island/constants";
import { easeInCubic, easeOutCubic } from "@/components/island/motion";
import { clamp01, easeInOutCubic, easeOutBack, lerp } from "@/lib/ease";
import { SQUARES } from "@/lib/heat";
import { BURY_DROP_MS, BURY_SINK_MS, type PlayDirector } from "./director";

// The same cycle as the hero's shovel: it hovers, drops in 320ms and lifts in 300ms.
const CYCLE_MS = 1400;
const DROP_MS = 320;
const LIFT_MS = 300;
const HOVER_HEIGHT = 1.2;
const TIP_Y = TILE_TOP_Y - 0.04;
const PUFF_MS = 700;
const GRAVITY = 9.8;
const SAND_SHADES = ["#E8C48A", "#D9B07A", "#F2D3A0", "#C99F68"];
const PUFF_GROUND_Y = TILE_TOP_Y + 0.05;

const TOUCH_REACH_PX = 12;
const DRAG_PX = 6;
const TAP_MS = 300;

/** What the picking layer needs to know, read at the moment of each press so it is never stale. */
export interface PickControl {
  enabled: boolean;
  isDug(square: number): boolean;
  onPick(square: number): void;
}

export interface AnchorElements {
  select: HTMLElement | null;
  ring: HTMLElement | null;
  clue: HTMLElement | null;
  /** The square the clue card hangs on, kept apart from the ring's because the ring fades first. */
  clueSquare: number;
  /** Names the card on show, so the scene decides once per card whether it opens above or below its tile. */
  clueKey: string;
  /** Where a square's centre is on the page, in pixels, or null before the scene has a camera. Set by the scene. */
  project: ((square: number) => { x: number; y: number } | null) | null;
}

export function Wake({ director }: { director: PlayDirector }) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    director.wake = () => invalidate();
    return () => {
      director.wake = null;
    };
  }, [director, invalidate]);
  return null;
}

export function PickLayer({ director, control }: { director: PlayDirector; control: MutableRefObject<PickControl> }) {
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  const scene = useThree((state) => state.scene);

  useEffect(() => {
    const element = gl.domElement;
    const raycaster = new Raycaster();
    const plane = new Plane(new Vector3(0, 1, 0), -TILE_TOP_Y);
    const hit = new Vector3();
    const ndc = new Vector2();
    const centre = new Vector3();
    const scratchMatrix = new Matrix4();
    let press: { id: number; x: number; y: number; at: number } | null = null;
    let blockers: Object3D[] | null = null;
    let blockersAt = 0;

    const aim = (clientX: number, clientY: number) => {
      const box = element.getBoundingClientRect();
      ndc.set(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      return box;
    };

    const onPlane = (clientX: number, clientY: number): number => {
      aim(clientX, clientY);
      if (raycaster.ray.intersectPlane(plane, hit) === null) return -1;
      const col = Math.round(hit.x / TILE_SPACING + 7.5);
      const rowIndex = Math.round(hit.z / TILE_SPACING + 7.5);
      if (col < 0 || col > 15 || rowIndex < 0 || rowIndex > 15) return -1;
      return rowIndex * 16 + col;
    };

    // A fingertip is bigger than a small tile, so a touch picks the tile whose centre is nearest, within 12px.
    const nearestCentre = (clientX: number, clientY: number): number => {
      const box = element.getBoundingClientRect();
      const px = clientX - box.left;
      const py = clientY - box.top;
      let best = -1;
      let bestDistance = TOUCH_REACH_PX;
      for (let square = 0; square < SQUARES; square++) {
        centre.set(tileX(square), TILE_TOP_Y, tileZ(square)).project(camera);
        const distance = Math.hypot((centre.x * 0.5 + 0.5) * box.width - px, (-centre.y * 0.5 + 0.5) * box.height - py);
        if (distance <= bestDistance) {
          best = square;
          bestDistance = distance;
        }
      }
      return best;
    };

    // A palm, the signpost or the lantern in front of a tile stops the press: the player cannot see that tile.
    const hiddenBehind = (clientX: number, clientY: number, square: number): boolean => {
      if (blockers === null || performance.now() - blockersAt > 2000) {
        const found: Object3D[] = [];
        scene.traverse((object) => {
          if (object.userData.occluder === true) found.push(object);
        });
        blockers = found;
        blockersAt = performance.now();
      }
      aim(clientX, clientY);
      centre.set(tileX(square), TILE_TOP_Y, tileZ(square));
      const toTile = centre.distanceTo(raycaster.ray.origin);
      raycaster.far = toTile - 0.05;
      const blocked = raycaster.intersectObjects(blockers, true).length > 0;
      raycaster.far = Infinity;
      return blocked;
    };

    const squareFor = (event: PointerEvent): number => {
      const touch = event.pointerType === "touch";
      const square = touch ? nearestCentre(event.clientX, event.clientY) : -1;
      return square >= 0 ? square : onPlane(event.clientX, event.clientY);
    };

    const onDown = (event: PointerEvent) => {
      press = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now() };
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      if (press !== null && Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_PX) {
        director.setHover(-1);
        return;
      }
      const square = onPlane(event.clientX, event.clientY);
      const closed = square >= 0 && control.current.isDug(square);
      const open = square >= 0 && control.current.enabled && !closed;
      director.setHover(open ? square : -1);
      if (open) element.style.cursor = "pointer";
      else if (closed && control.current.enabled) element.style.cursor = "not-allowed";
      else element.style.cursor = "";
    };

    const onUp = (event: PointerEvent) => {
      const started = press;
      press = null;
      if (started === null || started.id !== event.pointerId) return;
      const moved = Math.hypot(event.clientX - started.x, event.clientY - started.y);
      if (moved > DRAG_PX || performance.now() - started.at > TAP_MS) return;
      if (!control.current.enabled) return;
      const square = squareFor(event);
      if (square < 0 || hiddenBehind(event.clientX, event.clientY, square)) return;
      control.current.onPick(square);
    };

    const onLeave = () => {
      director.setHover(-1);
      element.style.cursor = "";
    };
    const onCancel = () => {
      press = null;
    };

    // The lab review pages let a script ask where a tile is on screen, so it can click and measure it.
    if (new URLSearchParams(window.location.search).has("preview")) {
      const where = (square: number, top: number, bottom: number) => {
        camera.updateMatrixWorld();
        const box = element.getBoundingClientRect();
        const xs: number[] = [];
        const ys: number[] = [];
        for (const dx of [-0.41, 0.41]) {
          for (const dz of [-0.41, 0.41]) {
            for (const y of [top, bottom]) {
              const point = centre.set(tileX(square) + dx, y, tileZ(square) + dz).project(camera);
              xs.push(box.left + (point.x * 0.5 + 0.5) * box.width);
              ys.push(box.top + (-point.y * 0.5 + 0.5) * box.height);
            }
          }
        }
        return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
      };
      const tileMesh = () => {
        let found: InstancedMesh | null = null;
        scene.traverse((object) => {
          const mesh = object as InstancedMesh;
          if (mesh.isInstancedMesh && mesh.count === SQUARES && mesh.geometry.getAttribute("aGlow") !== undefined) found = mesh;
        });
        return found as InstancedMesh | null;
      };
      // The open chest's outline on screen, from the same body and lid boxes the chest is built from.
      const chestOutline = () => {
        if (director.plan.hitIndex === null) return null;
        const square = director.plan.hunt.treasure;
        camera.updateMatrixWorld();
        const box = element.getBoundingClientRect();
        const turn = Math.PI / 4;
        const open = -1.9;
        const place = (x: number, y: number, z: number) =>
          centre.set(tileX(square) + x * Math.cos(turn) + z * Math.sin(turn), 0.35 + y, tileZ(square) - x * Math.sin(turn) + z * Math.cos(turn)).project(camera);
        const points: Vector3[] = [];
        for (const x of [-0.5, 0.5]) {
          for (const y of [0, 0.6]) for (const z of [-0.35, 0.35]) points.push(place(x, y, z).clone());
          for (const y of [0, 0.25]) {
            for (const z of [0, 0.7]) points.push(place(x, 0.6 + y * Math.cos(open) - z * Math.sin(open), -0.35 + y * Math.sin(open) + z * Math.cos(open)).clone());
          }
        }
        const xs = points.map((p) => box.left + (p.x * 0.5 + 0.5) * box.width);
        const ys = points.map((p) => box.top + (-p.y * 0.5 + 0.5) * box.height);
        return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
      };
      // Where each hole disc is drawn, read back from the disc mesh itself.
      const holeDiscs = () => {
        const mesh = scene.getObjectByName("holes") as InstancedMesh | undefined;
        if (mesh === undefined) return [];
        const found: { square: number; scale: number; y: number; onCentre: boolean }[] = [];
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, scratchMatrix);
          const [x, y, z] = [scratchMatrix.elements[12], scratchMatrix.elements[13], scratchMatrix.elements[14]];
          const square = Math.round(z / TILE_SPACING + 7.5) * 16 + Math.round(x / TILE_SPACING + 7.5);
          found.push({ square, scale: scratchMatrix.elements[0], y, onCentre: Math.abs(x - tileX(square)) < 1e-3 && Math.abs(z - tileZ(square)) < 1e-3 });
        }
        return found;
      };
      (window as unknown as { __sooduPlay?: unknown }).__sooduPlay = {
        holes: holeDiscs,
        tileHeight: (square: number) => {
          const mesh = tileMesh();
          if (mesh === null) return null;
          mesh.getMatrixAt(square, scratchMatrix);
          return scratchMatrix.elements[13];
        },
        chestBox: chestOutline,
        centre: (square: number) => {
          camera.updateMatrixWorld();
          const box = element.getBoundingClientRect();
          const point = centre.set(tileX(square), TILE_TOP_Y, tileZ(square)).project(camera);
          return { x: box.left + (point.x * 0.5 + 0.5) * box.width, y: box.top + (-point.y * 0.5 + 0.5) * box.height };
        },
        topFace: (square: number) => where(square, TILE_TOP_Y, TILE_TOP_Y),
        wholeTile: (square: number) => where(square, TILE_TOP_Y, TILE_TOP_Y - 0.22),
      };
    }

    element.addEventListener("pointerdown", onDown);
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", onCancel);
    element.addEventListener("pointerleave", onLeave);
    return () => {
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onCancel);
      element.removeEventListener("pointerleave", onLeave);
      element.style.cursor = "";
    };
  }, [gl, camera, scene, director, control]);

  return null;
}

function shovelLift(director: PlayDirector): number {
  if (director.reduced) return HOVER_HEIGHT;
  const cycle = (director.now - director.shovel.since) % CYCLE_MS;
  const hold = CYCLE_MS - DROP_MS - LIFT_MS;
  if (cycle < hold) return HOVER_HEIGHT;
  if (cycle < hold + DROP_MS) return HOVER_HEIGHT * (1 - easeInCubic((cycle - hold) / DROP_MS));
  return HOVER_HEIGHT * easeOutCubic((cycle - hold - DROP_MS) / LIFT_MS);
}

// The hero's shovel, driven by the dig in flight instead of by the replay.
export function PlayShovel({ director }: { director: PlayDirector }) {
  const groupRef = useRef<Group>(null);
  const materials = useMemo(
    () => [
      new MeshStandardMaterial({ color: "#C98B52", roughness: 0.8, transparent: true }),
      new MeshStandardMaterial({ color: "#9A6636", roughness: 0.8, transparent: true }),
      new MeshStandardMaterial({ color: "#C9CED6", roughness: 0.35, metalness: 0.6, transparent: true }),
    ],
    [],
  );

  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    const { square, opacity } = director.shovel;
    const alpha = opacity.at(director.now);
    group.visible = square >= 0 && alpha > 0.01;
    if (!group.visible) return;
    group.position.set(tileX(square), TIP_Y + shovelLift(director), tileZ(square));
    for (const material of materials) material.opacity = alpha;
  });

  return (
    <group ref={groupRef} visible={false} rotation-y={Math.PI / 4}>
      <group rotation-z={0.22}>
        <mesh position={[0, 1.3, 0]} material={materials[0]} castShadow>
          <cylinderGeometry args={[0.05, 0.05, 1.6, 10]} />
        </mesh>
        <mesh position={[0, 2.1, 0]} rotation-z={Math.PI / 2} material={materials[1]} castShadow>
          <cylinderGeometry args={[0.06, 0.06, 0.34, 10]} />
        </mesh>
        <mesh position={[0, 0.25, 0]} material={materials[2]} castShadow>
          <boxGeometry args={[0.4, 0.5, 0.04]} />
        </mesh>
      </group>
    </group>
  );
}

// The hero's sand puff, thrown each time the looping shovel lands.
export function PlayPuff({ director, count }: { director: PlayDirector; count: number }) {
  const meshRef = useRef<InstancedMesh>(null);
  const dummy = useMemo(() => new Object3D(), []);
  const grains = useMemo(() => {
    const random = seeded(7);
    return Array.from({ length: count }, () => ({
      angle: random() * Math.PI * 2,
      out: 1 + random(),
      up: 2 + random() * 2,
      spin: random() * 6,
    }));
  }, [count]);

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const color = new Color();
    const random = seeded(31);
    for (let i = 0; i < count; i++) {
      color.set(SAND_SHADES[Math.floor(random() * SAND_SHADES.length)]);
      mesh.setColorAt(i, color);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.count = 0;
  }, [count]);

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const { square, since, opacity } = director.shovel;
    const live = square >= 0 && opacity.at(director.now) > 0.3 && !director.reduced;
    const landedAt = CYCLE_MS - LIFT_MS;
    const age = live ? (((director.now - since) % CYCLE_MS) - landedAt + CYCLE_MS) % CYCLE_MS : Infinity;
    if (!(age >= 0 && age < PUFF_MS)) {
      mesh.count = 0;
      return;
    }
    const seconds = age / 1000;
    const shrink = 1 - age / PUFF_MS;
    for (let i = 0; i < count; i++) {
      const grain = grains[i];
      const y = TILE_TOP_Y + 0.1 + grain.up * seconds - 0.5 * GRAVITY * seconds * seconds;
      dummy.position.set(
        tileX(square) + Math.cos(grain.angle) * grain.out * seconds,
        Math.max(y, PUFF_GROUND_Y),
        tileZ(square) + Math.sin(grain.angle) * grain.out * seconds,
      );
      dummy.rotation.set(grain.spin * seconds, grain.spin * seconds * 0.7, 0);
      dummy.scale.setScalar(shrink);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, count]} frustumCulled={false}>
      <boxGeometry args={[0.08, 0.08, 0.08]} />
      <meshStandardMaterial roughness={0.9} />
    </instancedMesh>
  );
}

const HOLE_RADIUS = 0.2;
const HOLE_OPACITY = 0.7;
const HOLE_OPEN_MS = 220;
// The tile is 0.22 thick and centred on its own height, so its top face is half that above it. The disc floats a hair over.
const TILE_HALF_THICKNESS = 0.11;
const HOLE_LIFT = 0.003;

function findTiles(scene: Object3D): InstancedMesh | null {
  let found: InstancedMesh | null = null;
  scene.traverse((object) => {
    const mesh = object as InstancedMesh;
    if (mesh.isInstancedMesh && mesh.count === SQUARES && mesh.geometry.getAttribute("aGlow") !== undefined) found = mesh;
  });
  return found;
}

// A dark disc on the top of every square that has been dug, so a dug square never reads as a square the treasure
// could still be under. It rides on its tile, so it follows the tile's lift and dip.
export function HoleDiscs({ director }: { director: PlayDirector }) {
  const meshRef = useRef<InstancedMesh>(null);
  const materialRef = useRef<MeshBasicMaterial>(null);
  const tiles = useRef<InstancedMesh | null>(null);
  const dummy = useMemo(() => new Object3D(), []);
  const matrix = useMemo(() => new Matrix4(), []);
  const scene = useThree((state) => state.scene);

  useFrame(() => {
    const mesh = meshRef.current;
    const material = materialRef.current;
    if (!mesh || !material) return;
    // In the chain view the board is plain sand, so the discs fade out with it.
    const keep = 1 - director.chainShare();
    material.opacity = HOLE_OPACITY * keep;
    if (keep <= 0.001) {
      mesh.count = 0;
      return;
    }
    if (tiles.current === null) tiles.current = findTiles(scene);
    let count = 0;
    for (const [square, startedAt] of director.holes) {
      const age = director.now - startedAt;
      if (age < 0) continue;
      let tileY = TILE_REST_Y;
      if (tiles.current !== null) {
        tiles.current.getMatrixAt(square, matrix);
        tileY = matrix.elements[13];
      }
      dummy.position.set(tileX(square), tileY + TILE_HALF_THICKNESS + HOLE_LIFT, tileZ(square));
      dummy.rotation.set(-Math.PI / 2, 0, 0);
      dummy.scale.setScalar(director.reduced ? 1 : Math.max(easeOutBack(age / HOLE_OPEN_MS), 0.001));
      dummy.updateMatrix();
      mesh.setMatrixAt(count++, dummy.matrix);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} name="holes" args={[undefined, undefined, SQUARES]} frustumCulled={false}>
      <circleGeometry args={[HOLE_RADIUS, 32]} />
      <meshBasicMaterial ref={materialRef} color="#160F24" opacity={HOLE_OPACITY} transparent depthWrite={false} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
    </instancedMesh>
  );
}

const RING_RADIUS = 0.46;
const RING_PULSE_MS = 1200;

// A thin gold ring flat on the picked tile, breathing from 1.0 to 1.08 every 1200ms.
export function SelectRing({ director }: { director: PlayDirector }) {
  const ref = useRef<Mesh>(null);
  useFrame(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const square = director.look.selected;
    mesh.visible = square >= 0;
    if (square < 0) return;
    const breath = director.reduced ? 0 : 0.5 - 0.5 * Math.cos((director.now / RING_PULSE_MS) * Math.PI * 2);
    mesh.position.set(tileX(square), TILE_TOP_Y + 0.08 + 0.03, tileZ(square));
    mesh.scale.setScalar(1 + 0.08 * breath);
  });
  return (
    <mesh ref={ref} visible={false} rotation-x={Math.PI / 2}>
      <torusGeometry args={[RING_RADIUS, 0.028, 8, 48]} />
      <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={1.5} toneMapped={false} />
    </mesh>
  );
}

const CUBE_SIZE = 0.5;
const CUBE_DROP_FROM = TILE_TOP_Y + 4;
const CUBE_ON_SAND = TILE_TOP_Y + CUBE_SIZE / 2;
const CUBE_SUNK = -0.4;
const REDUCED_FADE_MS = 600;

// The treasure going into the ground: a glowing gold cube drops onto the middle of the grid and sinks out of sight.
export function BuryCube({ director }: { director: PlayDirector }) {
  const ref = useRef<Mesh>(null);
  const material = useMemo(
    () =>
      new MeshStandardMaterial({
        color: "#FFC94D",
        emissive: "#FFC94D",
        emissiveIntensity: 2,
        toneMapped: false,
        transparent: true,
      }),
    [],
  );

  useFrame(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const age = director.now - director.buryAt;
    if (director.reduced) {
      const fade = 1 - clamp01(age / REDUCED_FADE_MS);
      mesh.visible = age >= 0 && fade > 0.01;
      if (!mesh.visible) return;
      material.opacity = fade;
      mesh.position.set(0, CUBE_ON_SAND, 0);
      mesh.rotation.y = 0;
      return;
    }
    const inside = director.buryAge();
    mesh.visible = inside !== null;
    if (inside === null) return;
    material.opacity = 1;
    if (inside < BURY_DROP_MS) {
      mesh.position.set(0, lerp(CUBE_DROP_FROM, CUBE_ON_SAND, easeInCubic(inside / BURY_DROP_MS)), 0);
    } else {
      mesh.position.set(0, lerp(CUBE_ON_SAND, CUBE_SUNK, easeInOutCubic((inside - BURY_DROP_MS) / BURY_SINK_MS)), 0);
    }
    mesh.rotation.y = (inside / 1000) * 5;
  });

  return (
    <mesh ref={ref} visible={false} material={material}>
      <boxGeometry args={[CUBE_SIZE, CUBE_SIZE, CUBE_SIZE]} />
    </mesh>
  );
}

const ABOVE_SELECTED = 0.9;
const ABOVE_CLUE = 1.1;
// A clue card that would reach above this many pixels from the top of the page opens below its tile instead.
const CLUE_TOP_LIMIT_PX = 72;
const CLUE_GAP_PX = 4;
const TILE_FRONT_Z = 0.41;
const TILE_BOTTOM_Y = TILE_TOP_Y - 0.22;

// Moves each floating label to where its tile is on screen, once per frame, straight on the page elements.
export function AnchorProjector({ director, anchors }: { director: PlayDirector; anchors: RefObject<AnchorElements> }) {
  const point = useMemo(() => new Vector3(), []);
  const decidedKey = useRef("");
  const below = useRef(false);

  const getState = useThree((state) => state.get);
  useEffect(() => {
    const refs = anchors.current;
    if (!refs) return;
    refs.project = (square) => {
      const { camera, size } = getState();
      camera.updateMatrixWorld();
      point.set(tileX(square), TILE_TOP_Y, tileZ(square)).project(camera);
      return { x: (point.x * 0.5 + 0.5) * size.width, y: (-point.y * 0.5 + 0.5) * size.height };
    };
    return () => {
      refs.project = null;
    };
  }, [anchors, getState, point]);

  useFrame((state) => {
    const refs = anchors.current;
    if (!refs) return;
    const { camera, size } = state;
    camera.updateMatrixWorld();
    const screen = (square: number, height: number, depth = 0): [number, number] => {
      point.set(tileX(square), TILE_TOP_Y + height, tileZ(square) + depth).project(camera);
      return [(point.x * 0.5 + 0.5) * size.width, (-point.y * 0.5 + 0.5) * size.height];
    };
    const place = (element: HTMLElement | null, square: number, height: number) => {
      if (!element) return;
      if (square < 0) {
        element.style.visibility = "hidden";
        return;
      }
      const [px, py] = screen(square, height);
      element.style.visibility = "visible";
      element.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
    };
    place(refs.select, director.anchors.select, ABOVE_SELECTED);
    place(refs.ring, director.anchors.ring, 0);

    const card = refs.clue;
    if (!card) return;
    if (refs.clueSquare < 0) {
      card.style.visibility = "hidden";
      return;
    }
    const inner = card.firstElementChild as HTMLElement | null;
    // The card opens below its tile when above would run under the top bar. It is decided once per card.
    if (inner && refs.clueKey !== decidedKey.current && inner.offsetHeight > 0) {
      const [, above] = screen(refs.clueSquare, ABOVE_CLUE);
      below.current = above - inner.offsetHeight - CLUE_GAP_PX < CLUE_TOP_LIMIT_PX;
      decidedKey.current = refs.clueKey;
      inner.dataset.below = below.current ? "yes" : "no";
    }
    const [px, py] = below.current ? screen(refs.clueSquare, TILE_BOTTOM_Y - TILE_TOP_Y, TILE_FRONT_Z) : screen(refs.clueSquare, ABOVE_CLUE);
    card.style.visibility = "visible";
    card.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
  });
  return null;
}

const REST_AFTER_MS = 160;
// Damping leaves the camera creeping by tiny amounts for a while, which is not movement to anyone looking.
const MOVED_BY = 0.002;

// Tells the screen when the camera has stopped after moving, so the banner can pick its slot once and not every frame.
export function CameraRest({ onRest }: { onRest: () => void }) {
  const camera = useThree((state) => state.camera);
  const last = useMemo(() => ({ x: NaN, y: NaN, z: NaN }), []);
  const moving = useRef({ since: 0, pending: false });

  useFrame(() => {
    const { x, y, z } = camera.position;
    if (Math.abs(x - last.x) < MOVED_BY && Math.abs(y - last.y) < MOVED_BY && Math.abs(z - last.z) < MOVED_BY) return;
    last.x = x;
    last.y = y;
    last.z = z;
    moving.current = { since: performance.now(), pending: true };
  });

  useEffect(() => {
    const timer = setInterval(() => {
      const state = moving.current;
      if (state.pending && performance.now() - state.since > REST_AFTER_MS) {
        state.pending = false;
        onRest();
      }
    }, 80);
    return () => clearInterval(timer);
  }, [onRest]);
  return null;
}

/** Everything the play screen adds to the island, as children of the scene. */
export function PlayScene({
  director,
  control,
  anchors,
  puffCount,
  onRest,
}: {
  director: PlayDirector;
  control: MutableRefObject<PickControl>;
  anchors: RefObject<AnchorElements>;
  puffCount: number;
  onRest: () => void;
}) {
  return (
    <>
      <Wake director={director} />
      <PickLayer director={director} control={control} />
      <PlayShovel director={director} />
      <PlayPuff director={director} count={puffCount} />
      <HoleDiscs director={director} />
      <SelectRing director={director} />
      <BuryCube director={director} />
      <AnchorProjector director={director} anchors={anchors} />
      <CameraRest onRest={onRest} />
    </>
  );
}
