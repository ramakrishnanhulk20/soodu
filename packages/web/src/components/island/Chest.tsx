"use client";

import { Sparkles } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Group, InstancedMesh, Object3D, PointLight } from "three";
import { clamp01, easeInOutCubic, easeOutBack, lerp } from "@/lib/ease";
import type { FrameBus } from "@/lib/frameBus";
import { seeded, tileX, tileZ } from "./constants";

const RISE_MS = 650;
const LID_MS = 500;
const LID_OPEN = -1.9;
const HIDDEN_Y = -0.8;
const OUT_Y = 0.35;
const LIGHT_MAX = 12;
const COIN_PHASE_MS = 900;
const COIN_AIR_S = 0.8;
const GRAVITY = 9.8;
const CLOSE_MS = 250;
const SINK_FROM_MS = 150;
const SINK_MS = 350;
const LIGHT_OUT_MS = 400;
const SPARKLE_OUT_MS = 500;
const SPARKLE_IN_MS = 500;

interface ChestProps {
  bus: FrameBus;
  reduced: boolean;
  coinCount: number;
  sparkleCount: number;
}

export function Chest({ bus, reduced, coinCount, sparkleCount }: ChestProps) {
  const groupRef = useRef<Group>(null);
  const lidRef = useRef<Group>(null);
  const lightRef = useRef<PointLight>(null);
  const coinsRef = useRef<InstancedMesh>(null);
  const sparkleRef = useRef<Group>(null);
  const dummy = useMemo(() => new Object3D(), []);

  const coinFlights = useMemo(() => {
    const random = seeded(4242);
    return Array.from({ length: coinCount }, (_, i) => {
      const angle = (i / coinCount) * Math.PI * 2 + random() * 0.5;
      const speed = 0.4 + random() * 0.9;
      return {
        delay: i * 10,
        vx: Math.cos(angle) * speed,
        vz: Math.sin(angle) * speed,
        spinX: 6 + random() * 8,
        spinZ: 4 + random() * 8,
      };
    });
  }, [coinCount]);

  useLayoutEffect(() => {
    const coins = coinsRef.current;
    if (!coins) return;
    dummy.scale.setScalar(0);
    dummy.updateMatrix();
    for (let i = 0; i < coinCount; i++) coins.setMatrixAt(i, dummy.matrix);
    coins.instanceMatrix.needsUpdate = true;
  }, [coinCount, dummy]);

  useFrame(() => {
    const frame = bus.last;
    const group = groupRef.current;
    const lid = lidRef.current;
    const light = lightRef.current;
    if (!frame || !group || !lid || !light) return;
    const { plan, t } = frame;
    const sinceHit = t - plan.hitStart;
    const sinceLid = sinceHit - RISE_MS;
    const sinceExit = t - plan.exitStart;

    // The chest stays in the scene, sunk inside the island, so its materials are ready before the hit.
    group.position.x = tileX(plan.hunt.treasure);
    group.position.z = tileZ(plan.hunt.treasure);
    if (sinceHit < 0 || sinceExit >= SINK_FROM_MS + SINK_MS) {
      group.position.y = HIDDEN_Y;
      lid.rotation.x = 0;
      light.intensity = 0;
      const sparkles = sparkleRef.current;
      if (sparkles) sparkles.visible = false;
      return;
    }

    let y = lerp(HIDDEN_Y, OUT_Y, easeOutBack(sinceHit / RISE_MS));
    let angle = lerp(0, LID_OPEN, easeOutBack(sinceLid / LID_MS));
    let glow = clamp01(sinceLid / LID_MS);
    if (sinceExit > 0) {
      angle = lerp(angle, 0, easeInOutCubic(sinceExit / CLOSE_MS));
      y = lerp(OUT_Y, HIDDEN_Y, easeInOutCubic((sinceExit - SINK_FROM_MS) / SINK_MS));
      glow = 1 - clamp01(sinceExit / LIGHT_OUT_MS);
    }
    group.position.y = y;
    lid.rotation.x = angle;
    light.intensity = LIGHT_MAX * glow;

    if (reduced) return;

    const sparkles = sparkleRef.current;
    if (sparkles) {
      const burst = sinceExit > 0 ? 1 - clamp01(sinceExit / SPARKLE_OUT_MS) : easeOutBack(sinceLid / SPARKLE_IN_MS);
      sparkles.visible = sinceLid > 0 && burst > 0.01;
      sparkles.scale.setScalar(Math.max(burst, 0.01));
    }

    const coins = coinsRef.current;
    if (!coins) return;
    const flying = sinceLid >= 0 && sinceLid < COIN_PHASE_MS + 100 && sinceExit <= 0;
    for (let i = 0; i < coinCount; i++) {
      const flight = coinFlights[i];
      const air = (sinceLid - flight.delay) / 1000;
      if (!flying || air < 0 || air > COIN_AIR_S) {
        dummy.scale.setScalar(0);
      } else {
        const lift = (GRAVITY * COIN_AIR_S * air) / 2 - (GRAVITY * air * air) / 2;
        dummy.position.set(flight.vx * air, 0.62 + lift * 1.0, flight.vz * air);
        dummy.rotation.set(flight.spinX * air, 0, flight.spinZ * air);
        dummy.scale.setScalar(air > COIN_AIR_S - 0.08 ? Math.max((COIN_AIR_S - air) / 0.08, 0) : 1);
      }
      dummy.updateMatrix();
      coins.setMatrixAt(i, dummy.matrix);
    }
    coins.instanceMatrix.needsUpdate = true;
  });

  return (
    <group ref={groupRef} position={[0, HIDDEN_Y, 0]} rotation-y={Math.PI / 4}>
      <mesh position={[0, 0.3, 0]} castShadow receiveShadow>
        <boxGeometry args={[1, 0.6, 0.7]} />
        <meshStandardMaterial color="#8A5A3C" flatShading roughness={0.85} />
      </mesh>
      {[-0.3, 0.3].map((x) => (
        <mesh key={x} position={[x, 0.3, 0]} castShadow>
          <boxGeometry args={[0.1, 0.62, 0.74]} />
          <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={0.4} roughness={0.4} metalness={0.3} />
        </mesh>
      ))}
      <mesh position={[0, 0.48, 0.36]} castShadow>
        <boxGeometry args={[0.16, 0.2, 0.06]} />
        <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={0.4} roughness={0.4} metalness={0.3} />
      </mesh>
      <group ref={lidRef} position={[0, 0.6, -0.35]}>
        <mesh position={[0, 0.125, 0.35]} castShadow receiveShadow>
          <boxGeometry args={[1, 0.25, 0.7]} />
          <meshStandardMaterial color="#8A5A3C" flatShading roughness={0.85} />
        </mesh>
        {[-0.3, 0.3].map((x) => (
          <mesh key={x} position={[x, 0.125, 0.35]} castShadow>
            <boxGeometry args={[0.1, 0.27, 0.74]} />
            <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={0.4} roughness={0.4} metalness={0.3} />
          </mesh>
        ))}
      </group>
      <pointLight ref={lightRef} position={[0, 0.5, 0]} color="#FFC94D" intensity={0} distance={6} />
      {!reduced && (
        <>
          <instancedMesh ref={coinsRef} args={[undefined, undefined, coinCount]} frustumCulled={false}>
            <cylinderGeometry args={[0.12, 0.12, 0.04, 16]} />
            <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={0.6} roughness={0.35} metalness={0.4} />
          </instancedMesh>
          <group ref={sparkleRef} position={[0, 0.9, 0]} visible={false}>
            <Sparkles count={sparkleCount} color="#FFC94D" size={4} scale={[1.6, 1.4, 1.6]} speed={0.6} />
          </group>
        </>
      )}
    </group>
  );
}
