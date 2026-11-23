"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import { Group, MeshStandardMaterial } from "three";
import { clamp01 } from "@/lib/ease";
import type { FrameBus } from "@/lib/frameBus";
import { landingOf } from "@/lib/timeline";
import { easeInCubic, easeOutCubic } from "./motion";
import { TILE_TOP_Y, tileX, tileZ } from "./constants";

export const DROP_MS = 320;
const LIFT_MS = 300;
const FADE_IN_MS = 120;
const START_HEIGHT = 3;
const LIFT_HEIGHT = 1.2;
const TIP_Y = TILE_TOP_Y - 0.04;

export function Shovel({ bus }: { bus: FrameBus }) {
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
    const frame = bus.last;
    if (!group || !frame) return;
    const { plan, t, reduced } = frame;

    let active = -1;
    if (!reduced) {
      for (let k = 0; k < plan.digCount; k++) {
        const age = t - landingOf(plan, k);
        if (age >= -DROP_MS && age < LIFT_MS) {
          active = k;
          break;
        }
      }
    }
    group.visible = active >= 0;
    if (active < 0) return;

    const age = t - landingOf(plan, active);
    const square = plan.hunt.digs[active].square;
    let lift = 0;
    let opacity = 1;
    if (age < 0) {
      lift = START_HEIGHT * (1 - easeInCubic((age + DROP_MS) / DROP_MS));
      opacity = clamp01((age + DROP_MS) / FADE_IN_MS);
    } else {
      const q = age / LIFT_MS;
      lift = LIFT_HEIGHT * easeOutCubic(q);
      opacity = 1 - q;
    }
    group.position.set(tileX(square), TIP_Y + lift, tileZ(square));
    for (const material of materials) material.opacity = opacity;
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
