"use client";

import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Color, Group, InstancedMesh, Object3D } from "three";
import { seeded } from "./constants";

const TRUNK_PARTS = 7;
const PART_HEIGHT = 0.55;
const PART_SHIFT = 0.08;
const FRONDS = 6;
const CUBES = 220;
const LEAF_COLORS = ["#3FA66B", "#58C27D", "#2E8A55"];

interface PalmProps {
  position: [number, number, number];
  // The palm leans away from the middle of the island, so this is the angle of the lean.
  lean: number;
  swayPeriod: number;
  swayOffset: number;
  seed: number;
  animate: boolean;
}

export function Palm({ position, lean, swayPeriod, swayOffset, seed, animate }: PalmProps) {
  const canopyRef = useRef<Group>(null);
  const leavesRef = useRef<InstancedMesh>(null);

  const trunk = useMemo(
    () =>
      Array.from({ length: TRUNK_PARTS }, (_, i) => ({
        radius: 0.32 - (0.1 * i) / (TRUNK_PARTS - 1),
        x: i * PART_SHIFT,
        y: i * PART_HEIGHT + PART_HEIGHT / 2,
      })),
    [],
  );
  const crown: [number, number, number] = [(TRUNK_PARTS - 1) * PART_SHIFT, TRUNK_PARTS * PART_HEIGHT, 0];

  useLayoutEffect(() => {
    const mesh = leavesRef.current;
    if (!mesh) return;
    const random = seeded(seed);
    const dummy = new Object3D();
    const color = new Color();
    const perFrond = Math.floor((CUBES - 4) / FRONDS);
    let index = 0;
    for (let f = 0; f < FRONDS; f++) {
      const heading = (f / FRONDS) * Math.PI * 2 + random() * 0.4;
      for (let i = 0; i < perFrond; i++) {
        const u = (i + random()) / perFrond;
        const reach = 0.2 + u * 2.4;
        const across = (random() - 0.5) * 2 * (0.12 + 0.5 * Math.sin(Math.PI * Math.pow(u, 0.8)));
        const droop = 0.55 * reach - 0.3 * reach * reach;
        const along = [Math.cos(heading), Math.sin(heading)];
        dummy.position.set(
          along[0] * reach - along[1] * across,
          droop + (random() - 0.5) * 0.12,
          along[1] * reach + along[0] * across,
        );
        dummy.rotation.set(random() * 0.6, random() * Math.PI, random() * 0.6);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
        color.set(LEAF_COLORS[Math.floor(random() * LEAF_COLORS.length)]);
        mesh.setColorAt(index, color);
        index++;
      }
    }
    for (; index < CUBES; index++) {
      dummy.position.set((random() - 0.5) * 0.4, 0.15 + random() * 0.2, (random() - 0.5) * 0.4);
      dummy.rotation.set(random(), random() * Math.PI, random());
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
      color.set(LEAF_COLORS[0]);
      mesh.setColorAt(index, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [seed]);

  useFrame((state) => {
    const canopy = canopyRef.current;
    if (!canopy) return;
    canopy.rotation.z = animate
      ? 0.04 * Math.sin((state.clock.elapsedTime / swayPeriod) * Math.PI * 2 + swayOffset)
      : 0;
  });

  return (
    <group position={position} rotation-y={lean} userData={{ occluder: true }}>
      {trunk.map((part, i) => (
        <mesh key={i} position={[part.x, part.y, 0]} castShadow receiveShadow>
          <cylinderGeometry args={[part.radius * 0.92, part.radius, PART_HEIGHT, 8]} />
          <meshStandardMaterial color="#8A5A3C" flatShading roughness={0.9} />
        </mesh>
      ))}
      <group ref={canopyRef} position={crown}>
        <instancedMesh ref={leavesRef} args={[undefined, undefined, CUBES]} castShadow receiveShadow frustumCulled={false}>
          <boxGeometry args={[0.32, 0.32, 0.32]} />
          <meshStandardMaterial flatShading roughness={0.8} />
        </instancedMesh>
      </group>
    </group>
  );
}
