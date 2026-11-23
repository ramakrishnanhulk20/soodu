"use client";

import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import type { PointLight } from "three";

interface LanternProps {
  position: [number, number, number];
  animate: boolean;
}

const BASE_INTENSITY = 6;

export function Lantern({ position, animate }: LanternProps) {
  const lightRef = useRef<PointLight>(null);

  // Two slow sine waves of different lengths give a soft, uneven flicker between 0.92 and 1.08.
  useFrame((state) => {
    const light = lightRef.current;
    if (!light) return;
    const time = state.clock.elapsedTime;
    const wobble = animate ? 0.6 * Math.sin((time / 0.8) * Math.PI * 2) + 0.4 * Math.sin((time / 0.53) * Math.PI * 2 + 1.3) : 0;
    light.intensity = BASE_INTENSITY * (1 + 0.08 * wobble);
  });

  return (
    <group position={position} userData={{ occluder: true }}>
      <mesh position={[0, 1.1, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.18, 2.2, 0.18]} />
        <meshStandardMaterial color="#8A5A3C" flatShading roughness={0.9} />
      </mesh>
      <mesh position={[0, 2.5, 0]} castShadow>
        <boxGeometry args={[0.5, 0.6, 0.5]} />
        <meshStandardMaterial color="#FFC94D" emissive="#FFC94D" emissiveIntensity={3} toneMapped={false} />
      </mesh>
      {[-0.22, 0.22].flatMap((x) =>
        [-0.22, 0.22].map((z) => (
          <mesh key={`${x}:${z}`} position={[x, 2.5, z]} castShadow>
            <boxGeometry args={[0.06, 0.64, 0.06]} />
            <meshStandardMaterial color="#6E4A2F" flatShading roughness={0.9} />
          </mesh>
        )),
      )}
      <mesh position={[0, 2.86, 0]} castShadow>
        <boxGeometry args={[0.66, 0.1, 0.66]} />
        <meshStandardMaterial color="#6E4A2F" flatShading roughness={0.9} />
      </mesh>
      <mesh position={[0, 2.16, 0]} castShadow>
        <boxGeometry args={[0.6, 0.08, 0.6]} />
        <meshStandardMaterial color="#6E4A2F" flatShading roughness={0.9} />
      </mesh>
      <pointLight ref={lightRef} position={[0, 2.5, 0]} color="#FFC94D" intensity={BASE_INTENSITY} distance={9} />
    </group>
  );
}
