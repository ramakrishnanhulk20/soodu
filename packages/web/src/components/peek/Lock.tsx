"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { Color, type Group, MeshStandardMaterial } from "three";

const GOLD = new Color("#FFC94D");
const CORAL = new Color("#FF6B3D");
const SHAKE_S = 0.6;
const REST_GLOW = 0.55;
const SEALED_GLOW = 1.1;

interface LockProps {
  /** Refusals so far. Each new one shakes the lock. */
  hits: number;
  /** Every attempt was refused: the lock glows steadily. */
  sealed: boolean;
  reduced: boolean;
  /** Height of the lock's centre above the board, and its size, both in island units. */
  y: number;
  scale: number;
}

/** A padlock hanging over the board. It is the island's answer to every attempt: a shake, a flash, still shut. */
export function Lock({ hits, sealed, reduced, y, scale }: LockProps) {
  const group = useRef<Group>(null);
  const seen = useRef(hits);
  const shakenAt = useRef(Number.NEGATIVE_INFINITY);
  const invalidate = useThree((state) => state.invalidate);
  const metal = useMemo(
    () => new MeshStandardMaterial({ color: "#FFC94D", emissive: "#FFC94D", emissiveIntensity: REST_GLOW, roughness: 0.4, metalness: 0.35, toneMapped: false }),
    [],
  );
  const keyhole = useMemo(() => new MeshStandardMaterial({ color: "#160F24", roughness: 0.9 }), []);

  useEffect(
    () => () => {
      metal.dispose();
      keyhole.dispose();
    },
    [metal, keyhole],
  );

  useEffect(() => {
    if (hits > seen.current) shakenAt.current = performance.now();
    seen.current = hits;
    invalidate();
  }, [hits, sealed, invalidate]);

  useFrame((state) => {
    const lock = group.current;
    if (!lock) return;
    const since = (performance.now() - shakenAt.current) / 1000;
    const struck = !reduced && since < SHAKE_S ? 1 - since / SHAKE_S : 0;
    const t = state.clock.elapsedTime;
    // The lock always faces the camera, so it reads as a lock from any side the island is spun to.
    const facing = Math.atan2(state.camera.position.x, state.camera.position.z);
    lock.rotation.y = facing + (reduced ? 0 : Math.sin(t * 0.6) * 0.18);
    // Before the first refusal `since` is infinite, and the sine of infinity is not a number: it would erase the lock.
    lock.rotation.z = struck > 0 ? struck * Math.sin(since * 44) * 0.2 : 0;
    lock.position.y = y + (reduced ? 0 : Math.sin(t * 1.1) * 0.12 * scale);
    metal.emissive.copy(GOLD).lerp(CORAL, struck);
    metal.emissiveIntensity = (sealed ? SEALED_GLOW : REST_GLOW) + struck * 1.6;
  });

  return (
    <group ref={group} position={[0, y, 0]} scale={scale}>
      <mesh material={metal} castShadow>
        <boxGeometry args={[1.5, 1.15, 0.55]} />
      </mesh>
      <mesh material={metal} position={[0, 0.575, 0]} castShadow>
        <torusGeometry args={[0.46, 0.115, 14, 28, Math.PI]} />
      </mesh>
      <mesh material={keyhole} position={[0, 0.06, 0.281]}>
        <circleGeometry args={[0.17, 24]} />
      </mesh>
      <mesh material={keyhole} position={[0, -0.16, 0.281]}>
        <planeGeometry args={[0.14, 0.36]} />
      </mesh>
    </group>
  );
}
