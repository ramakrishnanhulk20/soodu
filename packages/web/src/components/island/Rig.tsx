"use client";

import { OrbitControls } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useRef, type ElementRef } from "react";
import { Fog, PerspectiveCamera } from "three";
import type { CameraOverride } from "./cameraOverride";
import { CAMERA_DISTANCE, FOG_FAR_RATIO, FOG_NEAR_RATIO, type Layout } from "./constants";
import { frameIsland, LOOK_AT, type WideFrame } from "./framing";

const IDLE_BEFORE_SWAY_MS = 4000;
const SWAY_AMOUNT = 0.18;
const SWAY_PERIOD_S = 14;
const SWAY_CATCH_UP = 1.5;

interface RigProps {
  layout: Layout;
  // The scroll story sets its own camera distance. The hero leaves this out and gets the layout's distance.
  distance?: number;
  reduced: boolean;
  frame: WideFrame | null;
  onDrag: () => void;
  // Scroll story only. The hero leaves this out.
  override?: CameraOverride;
  // Play screen only. Sway off keeps the board still under a finger; polar locks the up and down angle; viewOffset
  // moves the picture by pixels, positive meaning up.
  sway?: boolean;
  polar?: number;
  viewOffset?: { x: number; y: number };
}

export function Rig({ layout, distance: distanceOverride, reduced, frame, onDrag, override, sway = true, polar, viewOffset }: RigProps) {
  const camera = useThree((state) => state.camera) as PerspectiveCamera;
  const scene = useThree((state) => state.scene);
  const size = useThree((state) => state.size);
  const controlsRef = useRef<ElementRef<typeof OrbitControls>>(null);
  const lastTouched = useRef(-Infinity);
  const dragging = useRef(false);
  const startAzimuth = useRef(Math.atan2(camera.position.x, camera.position.z));

  // On wide screens the island is placed from the measured copy and replay bar. On a phone or tablet the island
  // has its own block, so the camera just looks at it from the fixed distance.
  useLayoutEffect(() => {
    const direction = camera.position.clone().sub(LOOK_AT).normalize();
    let distance = distanceOverride ?? CAMERA_DISTANCE[layout];
    if (layout !== "mobile" && frame) {
      const framing = frameIsland(size.width, size.height, camera.fov, direction, distance, frame);
      distance = framing.distance;
      camera.setViewOffset(size.width, size.height, framing.offsetX, framing.offsetY, size.width, size.height);
    } else if (viewOffset) {
      camera.setViewOffset(size.width, size.height, viewOffset.x, viewOffset.y, size.width, size.height);
    } else {
      camera.clearViewOffset();
    }
    camera.position.copy(LOOK_AT).addScaledVector(direction, distance);
    camera.updateProjectionMatrix();
    if (scene.fog instanceof Fog) {
      scene.fog.near = distance * FOG_NEAR_RATIO;
      scene.fog.far = distance * FOG_FAR_RATIO;
    }
  }, [camera, scene, layout, distanceOverride, frame, viewOffset?.x, viewOffset?.y, size.width, size.height]);

  useFrame((state, delta) => {
    const controls = controlsRef.current;
    if (!sway || !controls || reduced || dragging.current) return;
    if (override?.engaged()) return;
    if (performance.now() - lastTouched.current < IDLE_BEFORE_SWAY_MS) return;
    const target = startAzimuth.current + SWAY_AMOUNT * Math.sin((state.clock.elapsedTime / SWAY_PERIOD_S) * Math.PI * 2);
    const current = Math.atan2(camera.position.x - LOOK_AT.x, camera.position.z - LOOK_AT.z);
    const step = (target - current) * (1 - Math.exp(-SWAY_CATCH_UP * Math.min(delta, 0.1)));
    const offsetX = camera.position.x - LOOK_AT.x;
    const offsetZ = camera.position.z - LOOK_AT.z;
    const cos = Math.cos(step);
    const sin = Math.sin(step);
    camera.position.x = LOOK_AT.x + offsetX * cos + offsetZ * sin;
    camera.position.z = LOOK_AT.z - offsetX * sin + offsetZ * cos;
  }, -2);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!override || !controls) return;
    override.update({ camera, controls, scene, distance: distanceOverride ?? CAMERA_DISTANCE[layout], deltaMs: delta * 1000 });
  }, -1.5);

  return (
    <OrbitControls
      ref={controlsRef}
      target={[LOOK_AT.x, LOOK_AT.y, LOOK_AT.z]}
      enableZoom={false}
      enablePan={false}
      enableDamping
      dampingFactor={0.08}
      rotateSpeed={0.6}
      minPolarAngle={polar ?? 0.75}
      maxPolarAngle={polar ?? 1.15}
      onStart={() => {
        dragging.current = true;
        override?.dragStarted();
        onDrag();
      }}
      onEnd={() => {
        dragging.current = false;
        lastTouched.current = performance.now();
      }}
    />
  );
}
