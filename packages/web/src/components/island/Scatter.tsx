"use client";

import { Icosahedron } from "@react-three/drei";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Color, InstancedMesh, Object3D } from "three";
import { PROPS, seeded } from "./constants";

const ROCKS = 14;
const TUFTS = 60;
const BLADES = 3;
const RING_INNER = 8.6;
const RING_OUTER = 10.6;
// The dig grid reaches 7.16 from the centre. Nothing is scattered over it.
const GRID_EDGE = 7.5;

interface Spot {
  x: number;
  z: number;
}

// Picks spots on the rim ring that clear the props and the grid, always in the same order.
function scatter(count: number, spacing: number, random: () => number, taken: Spot[]): Spot[] {
  const spots: Spot[] = [];
  let tries = 0;
  while (spots.length < count && tries < 4000) {
    tries++;
    const angle = random() * Math.PI * 2;
    const radius = RING_INNER + random() * (RING_OUTER - RING_INNER);
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (Math.abs(x) < GRID_EDGE && Math.abs(z) < GRID_EDGE) continue;
    if (PROPS.some((prop) => Math.hypot(prop.x - x, prop.z - z) < prop.clear)) continue;
    if (taken.some((spot) => Math.hypot(spot.x - x, spot.z - z) < spacing)) continue;
    spots.push({ x, z });
  }
  return spots;
}

export function Scatter() {
  const grassRef = useRef<InstancedMesh>(null);

  const { rocks, tufts } = useMemo(() => {
    const random = seeded(2718);
    const rockSpots = scatter(ROCKS, 1.4, random, []);
    const rocks = rockSpots.map((spot) => ({
      ...spot,
      radius: 0.25 + random() * 0.35,
      spin: [random() * 3, random() * 3, random() * 3] as [number, number, number],
    }));
    const tuftSpots = scatter(TUFTS, 0.5, random, rockSpots);
    return { rocks, tufts: tuftSpots };
  }, []);

  useLayoutEffect(() => {
    const mesh = grassRef.current;
    if (!mesh) return;
    const random = seeded(99);
    const dummy = new Object3D();
    const color = new Color();
    let index = 0;
    for (const tuft of tufts) {
      for (let blade = 0; blade < BLADES; blade++) {
        const around = (blade / BLADES) * Math.PI * 2 + random();
        const size = 0.8 + random() * 0.5;
        dummy.position.set(tuft.x + Math.cos(around) * 0.07, 0.13 + 0.25 * size, tuft.z + Math.sin(around) * 0.07);
        dummy.rotation.set(Math.sin(around) * 0.25, 0, -Math.cos(around) * 0.25);
        dummy.scale.setScalar(size);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
        color.set(random() < 0.5 ? "#6FBF73" : "#4FA35A");
        mesh.setColorAt(index, color);
        index++;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [tufts]);

  return (
    <group>
      {rocks.map((rock, i) => (
        <Icosahedron
          key={i}
          args={[rock.radius, 0]}
          position={[rock.x, 0.1 + rock.radius * 0.35, rock.z]}
          rotation={rock.spin}
          scale={[1, 0.75, 1]}
          castShadow
          receiveShadow
        >
          <meshStandardMaterial color="#7D6A8C" flatShading roughness={0.9} />
        </Icosahedron>
      ))}
      <instancedMesh ref={grassRef} args={[undefined, undefined, tufts.length * BLADES]} castShadow receiveShadow frustumCulled={false}>
        <coneGeometry args={[0.06, 0.5, 5]} />
        <meshStandardMaterial flatShading roughness={0.9} />
      </instancedMesh>
    </group>
  );
}
