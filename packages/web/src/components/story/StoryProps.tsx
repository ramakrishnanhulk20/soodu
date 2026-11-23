"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { Group, InstancedMesh, Mesh, MeshStandardMaterial, Object3D, Vector3 } from "three";
import { TILE_TOP_Y, tileX, tileZ } from "@/components/island/constants";
import { clamp01 } from "@/lib/ease";
import type { StoryDirector } from "./director";
import { COIN_SCALE, CUBE_SIZE, STACK, STACK_TOP_Y, coinPose, cubeScale, cubeY, tilePoint, type Pose } from "./world";

// The 2D labels that float over the island. The overlay fills these in and the scene moves them every frame.
export interface OverlayRefs {
  stack: HTMLElement | null;
  padlock: HTMLElement | null;
  card: HTMLElement | null;
  checks: (HTMLElement | null)[];
}

export function Wake({ director }: { director: StoryDirector }) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    director.wake = () => invalidate();
    return () => {
      director.wake = null;
    };
  }, [director, invalidate]);
  return null;
}

export function CoinStack({ director }: { director: StoryDirector }) {
  const meshRef = useRef<InstancedMesh>(null);
  const dummy = useMemo(() => new Object3D(), []);
  const pose = useMemo<Pose>(() => ({ x: 0, y: 0, z: 0, scale: 0 }), []);

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    for (let i = 0; i < director.coins.length; i++) {
      const phase = director.coins[i].at(director.now);
      coinPose(i, phase, pose);
      dummy.position.set(pose.x, pose.y, pose.z);
      // A coin in flight tumbles. A coin in the stack lies flat.
      const spin = phase > 0 && phase < 1 ? phase : 0;
      dummy.rotation.set(spin * 9, 0, spin * 6);
      dummy.scale.setScalar(pose.scale * COIN_SCALE);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, director.coins.length]} frustumCulled={false} castShadow>
      <cylinderGeometry args={[0.12, 0.12, 0.04, 16]} />
      <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={0.6} roughness={0.35} metalness={0.4} />
    </instancedMesh>
  );
}

export function TreasureCube({ director }: { director: StoryDirector }) {
  const meshRef = useRef<Mesh>(null);
  const treasure = director.plan.hunt.treasure;

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const phase = director.cube.at(director.now);
    mesh.visible = phase > 0.001 && phase < 0.999;
    if (!mesh.visible) return;
    mesh.position.set(tileX(treasure), cubeY(phase), tileZ(treasure));
    mesh.scale.setScalar(cubeScale(phase));
    mesh.rotation.y = phase * 5;
  });

  return (
    <mesh ref={meshRef} visible={false}>
      <boxGeometry args={[CUBE_SIZE, CUBE_SIZE, CUBE_SIZE]} />
      <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={2} toneMapped={false} />
    </mesh>
  );
}

const OUTLINE_LENGTH = 0.9;
const OUTLINE_WIDTH = 0.05;
const OUTLINE_OFFSET = 0.43;

// A thin gold frame round the treasure tile, drawn in once the tile turns frost-white.
export function TileOutline({ director }: { director: StoryDirector }) {
  const groupRef = useRef<Group>(null);
  const treasure = director.plan.hunt.treasure;
  const material = useMemo(
    () =>
      new MeshStandardMaterial({
        color: "#FFC94D",
        emissive: "#FFC94D",
        emissiveIntensity: 2.2,
        toneMapped: false,
        transparent: true,
        opacity: 0,
      }),
    [],
  );

  useFrame(() => {
    const group = groupRef.current;
    if (!group) return;
    const progress = director.frost();
    group.visible = progress > 0.01;
    material.opacity = progress;
  });

  const bars: [number, number, number, number][] = [
    [0, -OUTLINE_OFFSET, OUTLINE_LENGTH, OUTLINE_WIDTH],
    [0, OUTLINE_OFFSET, OUTLINE_LENGTH, OUTLINE_WIDTH],
    [-OUTLINE_OFFSET, 0, OUTLINE_WIDTH, OUTLINE_LENGTH],
    [OUTLINE_OFFSET, 0, OUTLINE_WIDTH, OUTLINE_LENGTH],
  ];

  return (
    <group ref={groupRef} position={[tileX(treasure), TILE_TOP_Y + 0.015, tileZ(treasure)]} visible={false}>
      {bars.map(([x, z, width, depth]) => (
        <mesh key={`${x}:${z}`} position={[x, 0, z]} material={material}>
          <boxGeometry args={[width, 0.03, depth]} />
        </mesh>
      ))}
    </group>
  );
}

// Moves each floating label to where its point on the island is on screen, once per frame, straight on the page
// elements. Nothing here goes through React state.
export function AnchorProjector({ director, overlay }: { director: StoryDirector; overlay: RefObject<OverlayRefs> }) {
  const point = useMemo(() => new Vector3(), []);
  const squares = director.plan.hunt.digs.map((dig) => dig.square);
  const treasure = director.plan.hunt.treasure;

  useFrame((state) => {
    const refs = overlay.current;
    if (!refs) return;
    const { camera, size } = state;
    camera.updateMatrixWorld();
    const place = (element: HTMLElement | null, x: number, y: number, z: number) => {
      if (!element) return;
      point.set(x, y, z).project(camera);
      const px = (point.x * 0.5 + 0.5) * size.width;
      const py = (-point.y * 0.5 + 0.5) * size.height;
      element.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
    };

    if (refs.stack) {
      place(refs.stack, STACK.x, STACK_TOP_Y + 0.45, STACK.z);
      refs.stack.style.opacity = String(director.stackLabel.at(director.now));
    }

    if (refs.padlock) {
      const phase = director.cube.at(director.now);
      place(refs.padlock, tileX(treasure), cubeY(phase) + 0.55, tileZ(treasure));
      refs.padlock.style.opacity = String(clamp01(phase / 0.08) * (1 - clamp01((phase - 0.8) / 0.2)));
    }

    // The card sits over the tile of the second dig, the last one dug when step 4 is on screen.
    if (refs.card) place(refs.card, ...tilePoint(squares[1], 0.1));

    squares.forEach((square, i) => {
      const element = refs.checks[i];
      if (!element) return;
      const progress = director.check(i);
      place(element, ...tilePoint(square, 0.45));
      element.style.opacity = String(clamp01(progress * 1.5));
      element.style.setProperty("--s", (0.5 + 0.5 * progress).toFixed(3));
    });
  });

  return null;
}
