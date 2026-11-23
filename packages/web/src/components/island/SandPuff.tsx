"use client";

import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Color, InstancedMesh, Object3D } from "three";
import type { FrameBus } from "@/lib/frameBus";
import { landingOf } from "@/lib/timeline";
import { seeded, TILE_TOP_Y, tileX, tileZ } from "./constants";

const PUFF_MS = 700;
const GRAVITY = 9.8;
const SAND_SHADES = ["#E8C48A", "#D9B07A", "#F2D3A0", "#C99F68"];
const GROUND_Y = TILE_TOP_Y + 0.05;

export function SandPuff({ bus, count }: { bus: FrameBus; count: number }) {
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
    const frame = bus.last;
    if (!mesh || !frame) return;
    const { plan, t, reduced } = frame;

    let active = -1;
    if (!reduced) {
      for (let k = 0; k < plan.digCount; k++) {
        const age = t - landingOf(plan, k);
        if (age >= 0 && age < PUFF_MS) {
          active = k;
          break;
        }
      }
    }
    if (active < 0) {
      mesh.count = 0;
      return;
    }

    const age = t - landingOf(plan, active);
    const seconds = age / 1000;
    const square = plan.hunt.digs[active].square;
    const shrink = 1 - age / PUFF_MS;
    for (let i = 0; i < count; i++) {
      const grain = grains[i];
      const y = TILE_TOP_Y + 0.1 + grain.up * seconds - 0.5 * GRAVITY * seconds * seconds;
      dummy.position.set(
        tileX(square) + Math.cos(grain.angle) * grain.out * seconds,
        Math.max(y, GROUND_Y),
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
